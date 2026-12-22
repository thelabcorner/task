// Developer-only native renderer acceptance. Not an installed TASK runtime.
#[cfg(windows)]
fn main() {
    task_lib::composition_webview_probe::run()
}

#[cfg(not(windows))]
fn main() {
    eprintln!("The composition WebView2 probe requires Windows.");
    std::process::exit(1);
}
