//! Files attached to cells. A cell holds references to them ({id, name, mime_type, size_bytes}), the store the bytes.

use serde::Serialize;

/// The largest file taken (audio clips, covers, scripts).
pub const MAX_FILE_BYTES: usize = 200 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct StoredFile {
    /// Made up by the device that sends it, so sending it again changes nothing. Nobody can guess it.
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub content: Vec<u8>,
}

/// What a cell holds for each file.
#[derive(Debug, Serialize)]
pub struct FileRef {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: usize,
}

impl From<&StoredFile> for FileRef {
    fn from(file: &StoredFile) -> Self {
        Self { id: file.id.clone(), name: file.name.clone(), mime_type: file.mime_type.clone(), size_bytes: file.content.len() }
    }
}
