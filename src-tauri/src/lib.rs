// The ChurchFlow desktop wrapper. The app itself is the existing local-first web client
// (../app) — this crate puts it in a native window via Tauri.
//
// Two editions share this one crate:
//
//  * Cloud edition (the Mac/Windows builds in .github/workflows/desktop-build.yml): no server is
//    bundled. The frontend talks to the hosted sync server over HTTPS exactly like it does in a
//    browser, and works offline the same way (IndexedDB), syncing whenever there's a connection.
//
//  * Offline edition (.github/workflows/offline-windows-build.yml): the installer also carries a
//    copy of Node and the sync server ("local-server" resource, assembled by
//    scripts/prepare-offline.mjs). On start-up this starts that server on 127.0.0.1 -- this
//    computer only -- keeps it running for as long as the window is open, and tells the page where
//    it is (window.__CHURCHFLOW_LOCAL_API__, read by app/js/config.js). Nothing leaves the PC; the
//    church's records live in the app's data folder and are backed up by the server itself
//    (server/src/backup.js). Whether this is the offline edition is decided purely by whether the
//    "local-server" resource exists, so the cloud builds are unaffected.
use std::{
    fs::{self, OpenOptions},
    io::Write,
    net::{SocketAddr, TcpStream},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::menu::{Menu, MenuBuilder, SubmenuBuilder};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const LOCAL_PORT: u16 = 47821;

struct LocalServer(Mutex<Option<Child>>);

// A plain-text diary of start-up (startup.log, in the app's data folder), so that if the app ever
// fails to open there is something to look at instead of nothing. Windows only: the offline
// edition is the one that has to be fixable on a PC with no internet and no developer around.
static LOG_FILE: OnceLock<PathBuf> = OnceLock::new();

fn note(msg: &str) {
    if let Some(p) = LOG_FILE.get() {
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(p) {
            let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let _ = writeln!(f, "[{}] {}", secs, msg);
        }
    }
}

// Logs the problem and, on Windows, tells the person in a message box -- a desktop app that fails
// silently looks exactly like one that "never opens".
fn show_error(msg: &str) {
    note(msg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("powershell")
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:CF_MSG, 'The ChurchFlow')",
            ])
            .env("CF_MSG", msg)
            .creation_flags(0x0800_0000)
            .spawn();
    }
}

fn local_server_up() -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], LOCAL_PORT));
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

// Tauri hands back Windows paths in the verbatim form `\\?\C:\...`, which Node cannot load a
// script from. Strip the prefix so the same path works for both.
fn plain(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy().to_string();
    match s.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => path,
    }
}

// Starts the bundled server. Ok(None): this is the cloud edition, nothing is bundled. Err: this IS
// the offline edition but the server could not be started -- the reason is returned in plain words.
// The server's own standard input stays open for as long as this app runs: when the app closes --
// or crashes -- the input ends and the server stops with it.
fn start_local_server(app: &tauri::AppHandle) -> Result<Option<Child>, String> {
    let offline = app.config().identifier.ends_with(".offline");
    let res = plain(app.path().resource_dir().map_err(|e| format!("no resource folder: {e}"))?);
    let candidates = [res.join("local-server"), res.join("resources").join("local-server")];
    let base = candidates.iter().find(|p| p.join("server").join("src").join("local.js").exists());
    let Some(base) = base else {
        if offline {
            return Err(format!("The program files of the church server are missing from this installation (looked in {}). Please reinstall The ChurchFlow.", res.display()));
        }
        return Ok(None);
    };
    let node = base.join(if cfg!(windows) { "node.exe" } else { "node" });
    if !node.exists() {
        return Err(format!("node is missing from the installation ({}). Please reinstall The ChurchFlow.", node.display()));
    }
    let script = base.join("server").join("src").join("local.js");
    let data_dir = plain(app.path().app_data_dir().map_err(|e| format!("no data folder: {e}"))?);
    fs::create_dir_all(&data_dir).map_err(|e| format!("cannot create the data folder {}: {e}", data_dir.display()))?;
    let backup_dir = match app.path().document_dir() {
        Ok(d) => plain(d).join("ChurchFlow Backups"),
        Err(_) => data_dir.join("Backups"),
    };
    note(&format!("starting {} {}", node.display(), script.display()));
    let mut cmd = Command::new(&node);
    cmd.arg("--no-warnings")
        .arg(&script)
        .env("DATA_DIR", &data_dir)
        .env("BACKUP_DIR", &backup_dir)
        .env("PORT", LOCAL_PORT.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no black console window flashing up
    }
    cmd.spawn().map(Some).map_err(|e| format!("Windows would not start the church server ({}): {e}", node.display()))
}

// The window title follows the church ("Grace Chapel -- The ChurchFlow"). The page asks for it: a
// web page cannot change its own native window title.
#[tauri::command]
fn set_window_title(window: tauri::WebviewWindow, title: String) {
    let _ = window.set_title(&title);
}

// Printing. The Mac web view ignores a page's own window.print(), so on a Mac the page asks for
// printing here instead (printPage in app/js/ui.js), which opens the normal macOS print sheet --
// where "Save as PDF" also lives. Windows prints from the page itself and never calls this.
#[tauri::command]
fn print_page(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| format!("Could not open printing: {e}"))
}

// Exports (CSV, etc.). The Windows web view silently ignores a page's own "download this file"
// link, so the page hands the file to this command instead: it is saved in the person's Downloads
// folder (never overwriting an existing file) and Explorer opens with it selected. Returns the
// full path so the page can say where it went.
#[tauri::command]
fn save_export(app: tauri::AppHandle, name: String, contents: String) -> Result<String, String> {
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .map_err(|e| format!("Could not find the Downloads folder: {e}"))?;
    let dir = plain(dir);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not open the Downloads folder: {e}"))?;
    // Only a plain file name: no folders, none of the characters Windows does not allow.
    let clean: String = name
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let clean = if clean.trim().is_empty() { "export.txt".to_string() } else { clean };
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (clean.clone(), String::new()),
    };
    let mut path = dir.join(&clean);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    fs::write(&path, contents).map_err(|e| format!("Could not save the file: {e}"))?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.display())).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg("-R").arg(&path).spawn();
    }
    Ok(path.to_string_lossy().to_string())
}

// The offline edition's menu bar (File / Edit / Go / Help), like any Windows program. Items only
// carry an id; choosing one tells the page (window.__cfMenu in app/js/main.js) what to do, so the
// real behaviour lives in one place with the rest of the app.
fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let file = SubmenuBuilder::new(app, "File")
        .text("backup_now", "Back up now")
        .text("backup_settings", "Backup settings…")
        .separator()
        .text("sign_out", "Sign out")
        .separator()
        .quit()
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let go = SubmenuBuilder::new(app, "Go")
        .text("go_dashboard", "Home")
        .text("go_members", "Members")
        .text("go_ministries", "Ministries")
        .text("go_attendance", "Attendance")
        .text("go_announcements", "Notices")
        .text("go_programmes", "Programmes")
        .text("go_finance", "Finance")
        .text("go_reports", "Reports")
        .text("go_settings", "Settings")
        .build()?;
    let help = SubmenuBuilder::new(app, "Help")
        .text("help", "Help and Support")
        .text("about", "About The ChurchFlow")
        .build()?;
    MenuBuilder::new(app).item(&file).item(&edit).item(&go).item(&help).build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let dir = PathBuf::from(appdata).join(&context.config().identifier);
            if fs::create_dir_all(&dir).is_ok() {
                let _ = LOG_FILE.set(dir.join("startup.log"));
            }
        }
    }
    // The release build aborts on a panic with no window and no message; say something first.
    std::panic::set_hook(Box::new(|info| {
        show_error(&format!(
            "The ChurchFlow stopped unexpectedly.\n\n{info}\n\nA note about this was saved in startup.log (in the folder %APPDATA%\\com.joeystudios.churchflow.offline)."
        ));
    }));
    note("launching");

    let built = tauri::Builder::default()
        // See app/js/updater.js: it drives both of these from the frontend via
        // window.__TAURI__.updater / .process (app.withGlobalTauri, set in tauri.conf.json, is what
        // exposes that global). The offline edition turns the update check off -- see
        // tauri.offline.conf.json and updater.js -- since the church PC has no internet and its
        // installer is not the cloud app's.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![set_window_title, save_export, print_page])
        .on_menu_event(|app, event| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.eval(&format!("window.__cfMenu && window.__cfMenu('{}')", event.id().0));
            }
        })
        .setup(|app| {
            // The window opens straight away. The server is started first, but the page itself waits
            // for it (app/js/main.js), so a slow start shows as "starting", never as an app that
            // does not open.
            let mut offline = false;
            let mut child = None;
            if local_server_up() {
                if app.config().identifier.ends_with(".offline") {
                    // A second copy of the program: the first one owns the church records, and the
                    // records stop when it closes. Better to say so than to open a window that
                    // would break the moment the first is closed.
                    show_error("The ChurchFlow is already open. Look for it on the taskbar at the bottom of the screen. If you cannot find it, restart the computer and open it again.");
                    std::process::exit(0);
                }
                // Already answering (the cloud edition during development, say): use it as it is.
                offline = true;
                note("a server is already running; using it");
            } else {
                match start_local_server(app.handle()) {
                    Ok(Some(c)) => {
                        offline = true;
                        child = Some(c);
                        note("server process started");
                    }
                    Ok(None) => note("cloud edition: no bundled server"),
                    Err(e) => {
                        offline = true;
                        show_error(&e);
                    }
                }
            }
            let started = child.is_some();
            app.manage(LocalServer(Mutex::new(child)));

            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("The ChurchFlow")
                .inner_size(1280.0, 800.0)
                .min_inner_size(800.0, 500.0)
                .resizable(true);
            if offline {
                window = window.initialization_script(&format!(
                    "window.__CHURCHFLOW_LOCAL_API__ = 'http://127.0.0.1:{}';",
                    LOCAL_PORT
                ));
                window = window.maximized(true);
                match build_menu(app.handle()) {
                    Ok(menu) => window = window.menu(menu),
                    Err(e) => note(&format!("menu bar not created: {e}")),
                }
            }
            if let Err(e) = window.build() {
                show_error(&format!("The ChurchFlow window could not be opened: {e}\n\nIf this keeps happening, the Windows component \"WebView2\" may be missing or damaged."));
                return Err(e.into());
            }
            note("window opened");

            if started {
                // If the server never starts listening, say so rather than leave a blank page.
                thread::spawn(|| {
                    let deadline = Instant::now() + Duration::from_secs(60);
                    while !local_server_up() && Instant::now() < deadline {
                        thread::sleep(Duration::from_millis(200));
                    }
                    if local_server_up() {
                        note("server is answering");
                    } else {
                        show_error("The church server did not start. Close The ChurchFlow and open it again. If it still does not work, please send the file server.log (in the folder %APPDATA%\\com.joeystudios.churchflow.offline) to Joey Studios.");
                    }
                });
            }
            Ok(())
        })
        .build(context);
    let app = match built {
        Ok(a) => a,
        Err(e) => {
            show_error(&format!("The ChurchFlow could not start: {e}"));
            return;
        }
    };

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<LocalServer>() {
                if let Some(mut child) = state.0.lock().ok().and_then(|mut g| g.take()) {
                    drop(child.stdin.take()); // end of its input tells it to shut down cleanly
                    let deadline = Instant::now() + Duration::from_secs(4);
                    while Instant::now() < deadline {
                        if let Ok(Some(_)) = child.try_wait() {
                            return;
                        }
                        thread::sleep(Duration::from_millis(100));
                    }
                    let _ = child.kill();
                }
            }
        }
    });
}
