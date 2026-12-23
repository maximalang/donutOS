//! First-use provisioning for the free portable build's own local API only.
//! The caller supplies the existing generator; tests use inert fixture text.
use std::{
  fs,
  io::{self, Write},
  path::Path,
};

fn read_existing(path: &Path) -> io::Result<String> {
  let text = fs::read_to_string(path)?;
  let text = text.trim();
  if text.is_empty() {
    return Err(io::Error::new(
      io::ErrorKind::InvalidData,
      "empty local credential",
    ));
  }
  Ok(text.to_owned())
}

pub(super) fn load_or_create(path: &Path, generate: impl FnOnce() -> String) -> io::Result<String> {
  match read_existing(path) {
    Ok(existing) => return Ok(existing),
    Err(err) if err.kind() == io::ErrorKind::NotFound => (),
    Err(err) => return Err(err),
  }
  let parent = path.parent().unwrap_or_else(|| Path::new("."));
  fs::create_dir_all(parent)?;
  let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
  let candidate = generate();
  if candidate.is_empty() || candidate.trim() != candidate {
    return Err(io::Error::new(
      io::ErrorKind::InvalidData,
      "invalid generated credential",
    ));
  }
  tmp.write_all(candidate.as_bytes())?;
  tmp.as_file().sync_all()?;
  // Publish a complete file without replacing even a concurrent install's winner.
  match tmp.persist_noclobber(path) {
    Ok(_) => Ok(candidate),
    Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => read_existing(path),
    Err(err) => Err(err.error),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::{sync::mpsc, thread, time::Duration};

  #[test]
  fn independent_installs_and_existing_value_are_preserved() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a").join("local");
    let b = dir.path().join("b").join("local");
    let first = load_or_create(&a, || "FIXTURE_A".into()).unwrap();
    let other = load_or_create(&b, || "FIXTURE_B".into()).unwrap();
    assert_ne!(first, other);
    fs::write(&a, " FIXTURE_EXISTING\n").unwrap();
    assert_eq!(
      load_or_create(&a, || panic!("existing value regenerated")).unwrap(),
      "FIXTURE_EXISTING"
    );
    assert_eq!(fs::read_to_string(a).unwrap(), " FIXTURE_EXISTING\n");
  }

  #[test]
  fn concurrent_first_calls_return_the_single_persisted_value() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local");
    let first_path = path.clone();
    let (begin, observed_absent) = mpsc::channel();
    let (release, proceed) = mpsc::channel();
    let first = thread::spawn(move || {
      load_or_create(&first_path, || {
        begin.send(()).unwrap();
        let _ = proceed.recv_timeout(Duration::from_secs(4));
        "FIXTURE_FIRST".into()
      })
    });
    observed_absent
      .recv_timeout(Duration::from_secs(6))
      .unwrap();
    let second = load_or_create(&path, || "FIXTURE_SECOND".into()).unwrap();
    let _ = release.send(());
    let first = first.join().unwrap().unwrap();
    let saved = fs::read_to_string(&path).unwrap();
    assert!(first == saved && second == saved);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
  }

  #[test]
  fn invalid_existing_value_is_not_silently_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local");
    fs::write(&path, " \n").unwrap();
    assert_eq!(
      load_or_create(&path, || panic!("unexpected regeneration"))
        .unwrap_err()
        .kind(),
      io::ErrorKind::InvalidData
    );
    assert_eq!(fs::read_to_string(path).unwrap(), " \n");
  }

  #[test]
  fn missing_parent_or_invalid_candidate_never_returns_an_unstored_value() {
    let dir = tempfile::tempdir().unwrap();
    let blocked = dir.path().join("ordinary-file");
    fs::write(&blocked, "fixture").unwrap();
    assert!(load_or_create(&blocked.join("local"), || "FIXTURE_UNUSED".into()).is_err());
    let absent = dir.path().join("absent");
    assert!(load_or_create(&absent, String::new).is_err());
    assert!(load_or_create(&absent, || " PADDED_FIXTURE ".into()).is_err());
    assert!(!absent.exists());
  }
}
