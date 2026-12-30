//! Enumerate attributes, stable IDs and allocation in one directory query.
//! Fall back to handle-by-handle measurement if the volume lacks this class.
use super::*;
use std::{ffi::OsString, mem::offset_of, os::windows::ffi::OsStringExt};
use windows_sys::Win32::Foundation::ERROR_NO_MORE_FILES;
type Record = FILE_ID_EXTD_DIR_INFO;

pub(super) struct Entry {
    pub path: PathBuf,
    pub attrs: u32,
    pub value: Option<(Identity, Size)>,
}

fn decode(mut bytes: &[u8], parent: &Path, volume: u64, out: &mut Vec<Entry>) -> Option<()> {
    loop {
        // Check the bounds of each variable-length record before reading its fields.
        let next = u32::from_le_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
        let record = if next == 0 { bytes } else { bytes.get(..next)? };
        macro_rules! field {
            ($name:ident,$ty:ty) => {{
                let start = offset_of!(Record, $name);
                <$ty>::from_le_bytes(
                    record
                        .get(start..start + size_of::<$ty>())?
                        .try_into()
                        .ok()?,
                )
            }};
        }
        let len = field!(FileNameLength, u32) as usize;
        if !len.is_multiple_of(2) || len == 0 {
            return None;
        }
        let start = offset_of!(Record, FileName);
        let wide: Vec<_> = record
            .get(start..start + len)?
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let name = OsString::from_wide(&wide);
        if name != "." && name != ".." {
            if wide.iter().any(|n| matches!(n, 0 | 47 | 92 | 58)) {
                return None;
            }
            let attrs = field!(FileAttributes, u32);
            let path = parent.join(name);
            let value = if attrs & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                None
            } else if attrs & (FILE_ATTRIBUTE_COMPRESSED | FILE_ATTRIBUTE_SPARSE_FILE) != 0 {
                measure(&path)
            } else {
                let offset = offset_of!(Record, FileId);
                let id = record.get(offset..offset + 16)?.try_into().ok()?;
                if id == [0; 16] {
                    return None;
                }
                Some((
                    (volume, id),
                    Size {
                        logical: field!(EndOfFile, i64).try_into().ok()?,
                        disk: field!(AllocationSize, i64).try_into().ok()?,
                    },
                ))
            };
            out.push(Entry { path, attrs, value });
        }
        if next == 0 {
            return Some(());
        }
        bytes = bytes.get(next..)?;
    }
}

pub(super) fn entries(parent: &Path) -> Option<Vec<Entry>> {
    limited(parent, usize::MAX).map(|(_, entries)| entries)
}

pub(super) fn limited(parent: &Path, limit: usize) -> Option<(Identity, Vec<Entry>)> {
    let dir = fs::OpenOptions::new()
        .access_mode(FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(parent)
        .ok()?;
    let mut id = FILE_ID_INFO::default();
    // Output buffer matches FileIdInfo. The handle stays open through enumeration.
    if unsafe {
        GetFileInformationByHandleEx(
            dir.as_raw_handle(),
            FileIdInfo,
            (&raw mut id).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    } == 0
    {
        return None;
    }
    let mut result = Vec::new();
    let mut buffer = vec![0u64; 8192];
    loop {
        let len = size_of_val(buffer.as_slice());
        // The aligned allocation remains alive and no borrowed record escapes the loop.
        if unsafe {
            GetFileInformationByHandleEx(
                dir.as_raw_handle(),
                FileIdExtdDirectoryInfo,
                buffer.as_mut_ptr().cast(),
                len as u32,
            )
        } == 0
        {
            return (std::io::Error::last_os_error().raw_os_error()
                == Some(ERROR_NO_MORE_FILES as i32))
            .then_some(((id.VolumeSerialNumber, id.FileId.Identifier), result));
        }
        let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), len) };
        decode(bytes, parent, id.VolumeSerialNumber, &mut result)?;
        if result.len() > limit {
            return None;
        }
    }
}
