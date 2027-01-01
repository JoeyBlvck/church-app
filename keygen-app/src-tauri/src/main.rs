// ChurchFlow Keygen: a window for making licence keys for The ChurchFlow (Joey Studios only).
//
// It signs with the private key in ~/ChurchFlow Keys/churchflow-private-key.pem, which is never part
// of this app: copied to a computer without that file, the app cannot make keys. The key format is
// the same as tools/churchflow-keygen.mjs: "CF1.<payload>.<signature>", the payload being JSON with the
// church (c), its super admin's email (e), the plan (p), the last day (u), the day issued (i) and a
// little randomness (n), signed with Ed25519; server/src/license.js checks it with the public key.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ed25519_dalek::{pkcs8::DecodePrivateKey, Signer, SigningKey};
use serde::Serialize;
use std::{fs, io::Write, path::PathBuf};

fn keys_dir() -> PathBuf { PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("ChurchFlow Keys") }
fn private_key_path() -> PathBuf { keys_dir().join("churchflow-private-key.pem") }

#[derive(Serialize)]
struct Status { ready: bool, folder: String }

#[tauri::command]
fn status() -> Status { Status { ready: private_key_path().exists(), folder: keys_dir().display().to_string() } }

#[derive(Serialize)]
struct Made { key: String, file: String }

fn valid_date(d: &str) -> bool {
  let b = d.as_bytes();
  b.len() == 10 && b[4] == b'-' && b[7] == b'-' && d.chars().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

#[tauri::command]
fn make_key(church: String, email: String, plan: String, until: String, issued: String, nonce: String) -> Result<Made, String> {
  let church = church.split_whitespace().collect::<Vec<_>>().join(" ");
  let email = email.trim().to_lowercase();
  if church.is_empty() { return Err("Type the church's name exactly as it is in their app.".into()); }
  let at = email.find('@');
  if email.contains(' ') || at.is_none() || !email[at.unwrap()..].contains('.') { return Err("Type the email their super admin signs in with, like pastor@church.org.".into()); }
  // "never" makes an unlimited key, with no last day.
  let unlimited = until == "never";
  if !unlimited && !valid_date(&until) { return Err("Pick the last day the key works.".into()); }
  if !valid_date(&issued) || (!unlimited && until.as_str() <= issued.as_str()) { return Err("The last day must be after today.".into()); }
  let plan = if plan == "full" { "full" } else { "pilot" };
  let pem = fs::read_to_string(private_key_path())
    .map_err(|_| format!("The private key was not found in {}. This app only makes keys on the computer that holds it.", keys_dir().display()))?;
  let signing = SigningKey::from_pkcs8_pem(&pem).map_err(|_| "The private key file could not be read.".to_string())?;
  let payload = serde_json::json!({ "v": 1, "c": church, "e": email, "p": plan, "u": until, "i": issued, "n": nonce }).to_string();
  let body = URL_SAFE_NO_PAD.encode(payload.as_bytes());
  let sig = signing.sign(body.as_bytes());
  let key = format!("CF1.{}.{}", body, URL_SAFE_NO_PAD.encode(sig.to_bytes()));

  // A record of every key made, and a text file ready to send.
  let dir = keys_dir();
  let log = dir.join("issued-keys.csv");
  let new_log = !log.exists();
  let mut f = fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
  if new_log { writeln!(f, "issued,church,super admin email,plan,valid until,key").map_err(|e| e.to_string())?; }
  writeln!(f, "{},\"{}\",{},{},{},{}", issued, church.replace('"', "\"\""), email, plan, until, key).map_err(|e| e.to_string())?;
  let keys = dir.join("keys");
  fs::create_dir_all(&keys).map_err(|e| e.to_string())?;
  let safe: String = church.chars().filter(|c| c.is_alphanumeric() || *c == ' ' || *c == '-').collect();
  let file = keys.join(if unlimited { format!("{} - {} unlimited.txt", safe.trim(), plan) } else { format!("{} - {} until {}.txt", safe.trim(), plan, until) });
  let length = if unlimited { "unlimited (no end date)".to_string() } else { format!("valid until {}", until) };
  let text = format!(
    "The ChurchFlow licence key for {} (super admin: {})\n{}, {}\n\nIn The ChurchFlow: Settings > Church > Licence > paste the key > Save key.\n\n{}\n\nJoey Studios · 0547580808\n",
    church, email, if plan == "full" { "Full licence" } else { "Pilot licence" }, length, key);
  fs::write(&file, text).map_err(|e| e.to_string())?;
  Ok(Made { key, file: file.display().to_string() })
}

// Every key made so far (newest first), from issued-keys.csv.
#[tauri::command]
fn issued() -> Vec<Vec<String>> {
  let text = fs::read_to_string(keys_dir().join("issued-keys.csv")).unwrap_or_default();
  let mut rows: Vec<Vec<String>> = text.lines().skip(1).filter(|l| !l.trim().is_empty()).map(|line| {
    let (mut out, mut cur, mut quoted, mut chars) = (Vec::new(), String::new(), false, line.chars().peekable());
    while let Some(c) = chars.next() {
      match c {
        '"' if quoted && chars.peek() == Some(&'"') => { cur.push('"'); chars.next(); }
        '"' => quoted = !quoted,
        ',' if !quoted => { out.push(std::mem::take(&mut cur)); }
        _ => cur.push(c),
      }
    }
    out.push(cur);
    out
  }).collect();
  rows.reverse();
  rows
}

#[tauri::command]
fn open_folder() { let _ = std::process::Command::new("open").arg(keys_dir()).spawn(); }

fn main() {
  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![status, make_key, issued, open_folder])
    .run(tauri::generate_context!())
    .expect("error while running ChurchFlow Keygen");
}

// `KG_TEST_HOME=<folder with a throwaway ChurchFlow Keys/churchflow-private-key.pem> cargo test -- --nocapture`
// makes a key with that test key and prints it, for server/test to check with the matching public key.
#[cfg(test)]
mod tests {
  #[test]
  fn makes_a_key() {
    let Ok(home) = std::env::var("KG_TEST_HOME") else { return };
    std::env::set_var("HOME", home);
    let made = super::make_key("Love  Assemblies of God".into(), " Pastor@Love.org ".into(), "pilot".into(), "2027-12-31".into(), "2027-01-01".into(), "ab12cd34".into()).unwrap();
    println!("KEY={}", made.key);
    let forever = super::make_key("Love Assemblies of God".into(), "pastor@love.org".into(), "full".into(), "never".into(), "2027-01-01".into(), "ef56ab78".into()).unwrap();
    println!("NEVER={}", forever.key);
    assert!(super::make_key("".into(), "a@b.c".into(), "pilot".into(), "2027-12-31".into(), "2027-01-01".into(), "x".into()).is_err());
    assert!(super::make_key("X".into(), "nope".into(), "pilot".into(), "2027-12-31".into(), "2027-01-01".into(), "x".into()).is_err());
    assert!(super::make_key("X".into(), "a@b.c".into(), "pilot".into(), "2026-12-31".into(), "2027-01-01".into(), "x".into()).is_err());
  }
}
