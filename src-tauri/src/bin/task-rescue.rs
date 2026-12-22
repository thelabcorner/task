//! Task's standalone, no-webview recovery tool.
//! It remains usable if the Tauri/Chromium UI exits or fails to respond.
//! Usage: task-rescue list [N] | inspect PID | kill PID CREATION_TICKS --yes

use std::env;
use std::process::ExitCode;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use task_lib::native_process_list;
use task_lib::process_control;

fn usage() {
    eprintln!("Task Rescue · standalone native process control");
    eprintln!(
        "  task-rescue list [limit]                Lightweight process list (highest RAM first)"
    );
    eprintln!(
        "  task-rescue list-fast [limit]           Require native one-query snapshot (no fallback)"
    );
    eprintln!("  task-rescue inspect <pid>              Get exact kernel creation-time token");
    eprintln!("  task-rescue kill <pid> <ticks> --yes    Terminate matching process (exact token)");
    eprintln!("  No task may be terminated using only a PID.");
}

fn integer(text: &str, name: &str) -> Result<u32, String> {
    text.parse()
        .map_err(|_| format!("Invalid {}: {}", name, text))
}

fn list_native(limit: usize) -> Result<(), String> {
    let mut entries = native_process_list::snapshot()?;
    entries.sort_unstable_by(|a, b| b.working_set.cmp(&a.working_set).then(a.pid.cmp(&b.pid)));
    println!("PID       WORKING SET    THREADS   HANDLES   PROCESS");
    for row in entries.iter().take(limit) {
        println!(
            "{:<9} {:>8.1} MiB  {:>7}   {:>7}   {}",
            row.pid,
            row.working_set as f64 / 1_048_576.0,
            row.thread_count,
            row.handle_count,
            row.name
        );
    }
    println!("Native bounded kernel snapshot; use 'task-rescue inspect PID' for exact identity.");
    Ok(())
}

fn execute(args: &[String]) -> Result<(), String> {
    match args.first().map(String::as_str) {
        Some("list-fast") => {
            let limit = args
                .get(1)
                .map(|s| integer(s, "limit"))
                .transpose()?
                .unwrap_or(40)
                .clamp(1, 200) as usize;
            list_native(limit)
        }
        Some("list") => {
            let limit = args
                .get(1)
                .map(|s| integer(s, "limit"))
                .transpose()?
                .unwrap_or(40)
                .clamp(1, 200) as usize;
            // Recovery-first: native bulk read avoids opening process handles.
            // ABI variations retain the existing sysinfo fallback.
            match list_native(limit) {
                Ok(()) => return Ok(()),
                Err(error) => {
                    eprintln!("Native process query unavailable ({error}); falling back.")
                }
            }
            let mut system = System::new();
            system.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing().with_memory(),
            );
            let mut entries: Vec<_> = system
                .processes()
                .iter()
                .map(|(pid, proc)| {
                    (
                        pid.as_u32(),
                        proc.name().to_string_lossy().into_owned(),
                        proc.memory(),
                    )
                })
                .collect();
            entries.sort_unstable_by(|a, b| b.2.cmp(&a.2).then(a.0.cmp(&b.0)));
            println!("PID       WORKING SET    PROCESS");
            for (pid, name, bytes) in entries.into_iter().take(limit) {
                println!(
                    "{pid:<9} {mebibytes:>8.1} MiB  {name}",
                    mebibytes = bytes as f64 / 1_048_576.0
                );
            }
            println!("Use 'task-rescue inspect PID' to obtain an exact identity token.");
            Ok(())
        }
        Some("inspect") => {
            let pid = integer(args.get(1).ok_or("Missing PID")?, "PID")?;
            let ticks = process_control::creation_ticks(pid)?;
            println!("Process PID: {pid}");
            println!("Creation FILETIME ticks: {ticks}");
            println!("To terminate THIS precise kernel process object, run:");
            println!("  task-rescue kill {pid} {ticks} --yes");
            Ok(())
        }
        Some("kill") => {
            let pid = integer(args.get(1).ok_or("Missing PID")?, "PID")?;
            let ticks: u64 = args
                .get(2)
                .ok_or("Missing creation-time identity")?
                .parse()
                .map_err(|_| "Invalid creation-time token")?;
            if args.get(3).map(String::as_str) != Some("--yes") || args.len() != 4 {
                return Err(
                    "Termination requires an exact creation-time token and explicit --yes".into(),
                );
            }
            process_control::terminate_exact(pid, ticks)?;
            println!("Termination requested for verified PID {pid}.");
            Ok(())
        }
        _ => {
            usage();
            Err("Command required".into())
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    match execute(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Task Rescue: {error}");
            ExitCode::FAILURE
        }
    }
}
