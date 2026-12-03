//! Router — port Rust của `lib/router`. Hiện tại chỉ có engine dịch format
//! (`translator`); các module khác của tầng router (chat, executor,
//! model-catalog, combo…) sẽ được thêm vào đây bởi agent phụ trách sau.

pub mod chat;
pub mod combo;
pub mod catalog;
pub mod executor;
pub mod flow;
pub mod glm_credential;
pub mod translator;
