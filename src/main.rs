mod library;
mod media;
mod reader;
mod view;

use anyhow::{Context, Result, ensure};
use clap::{Parser, Subcommand};
use max_reader::{book::Book, speech};
use reader::Reader;
use rune::{App, AppSpec};
use std::{
    path::PathBuf,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

#[derive(Parser)]
#[command(
    version,
    about = "Max Reader. Open a local PDF or EPUB, or launch the reader with no arguments."
)]
struct Cli {
    /// Only use already verified local model files. Never start a model download.
    #[arg(long, global = true)]
    offline: bool,
    #[command(subcommand)]
    command: Option<Command>,
    file: Option<PathBuf>,
}

#[derive(Subcommand)]
enum Command {
    /// Print one page/chapter or stream all sections to stdout.
    Extract {
        file: PathBuf,
        #[arg(short, long)]
        section: Option<usize>,
    },
    /// Synthesize one page or chapter into a new WAV without playing it.
    Export {
        file: PathBuf,
        output: PathBuf,
        #[arg(short, long, default_value_t = 1)]
        section: usize,
        #[arg(short, long, default_value_t = 1)]
        voice: usize,
        #[arg(long, default_value_t = 1.)]
        speed: f32,
    },
    /// Save an entire book or an inclusive page/chapter range to one new M4A.
    Audiobook {
        file: PathBuf,
        output: PathBuf,
        #[arg(long, default_value_t = 1)]
        from: usize,
        #[arg(long)]
        to: Option<usize>,
        #[arg(short, long, default_value_t = 1)]
        voice: usize,
        #[arg(long, default_value_t = 1.)]
        speed: f32,
    },
    /// Verify or download both open voices and OCR for offline reading.
    Prepare {
        /// Skip OCR.
        #[arg(long, conflicts_with = "ocr_only")]
        voices_only: bool,
        /// Skip speech.
        #[arg(long)]
        ocr_only: bool,
    },
    /// List supported local speakers and their one-based numbers.
    Voices,
}

fn main() -> Result<()> {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let tooling = args
        .first()
        .and_then(|v| v.to_str())
        .is_some_and(|a| matches!(a, "--snap" | "--tree" | "--script" | "--scene" | "--size"));
    let mut reader = if tooling {
        Reader::sample()
    } else {
        let cli = Cli::parse();
        max_reader::set_cache_only(cli.offline);
        match cli.command {
            Some(Command::Extract { file, section }) => {
                let mut book = Book::open(&file)?;
                let range = if let Some(n) = section {
                    ensure!(n > 0, "Sections start at 1");
                    n - 1..n
                } else {
                    0..book.count()
                };
                for i in range {
                    println!(
                        "{}",
                        book.section(i)
                            .with_context(|| format!("Section {}", i + 1))?
                    );
                }
                return Ok(());
            }
            Some(Command::Export {
                file,
                output,
                section,
                voice,
                speed,
            }) => {
                ensure!(
                    section > 0 && voice > 0,
                    "Sections and voice numbers start at 1"
                );
                ensure!(
                    (0.5..=2.5).contains(&speed),
                    "Speed must be between 0.5 and 2.5"
                );
                let mut book = Book::open(&file)?;
                let passages = book.passages(section - 1, true)?;
                let total = passages.len();
                if total > 1 {
                    eprintln!("Exporting {total} passages to {}", output.display());
                }
                let mut last = Instant::now();
                return speech::export_passages(
                    &passages,
                    voice - 1,
                    speed,
                    &output,
                    &AtomicBool::new(false),
                    |done| {
                        if total > 1 && (done == total || last.elapsed() >= Duration::from_secs(2))
                        {
                            eprintln!("Rendered {done}/{total} passages");
                            last = Instant::now();
                        }
                    },
                );
            }
            Some(Command::Audiobook {
                file,
                output,
                from,
                to,
                voice,
                speed,
            }) => {
                ensure!(voice > 0, "Voice numbers start at 1");
                let mut book = Book::open(&file)?;
                let end = to.unwrap_or_else(|| book.count());
                speech::export_audiobook(
                    &mut book,
                    from..=end,
                    voice - 1,
                    speed,
                    &output,
                    &AtomicBool::new(false),
                    |status| eprintln!("{status}"),
                )?;
                eprintln!("Saved {}", output.display());
                return Ok(());
            }
            Some(Command::Prepare {
                voices_only,
                ocr_only,
            }) => {
                if !ocr_only {
                    // Only the first two catalog entries are open, even with a local checkpoint.
                    for voice in [0, 1] {
                        let name = speech::VOICES[voice];
                        eprintln!("Preparing {name}...");
                        speech::prepare(voice, &AtomicBool::new(false), |status| {
                            eprintln!("{status}")
                        })
                        .with_context(|| format!("Cannot prepare {name}"))?;
                    }
                }
                if !voices_only {
                    eprintln!("Preparing OCR (PP-OCRv6 Tiny)...");
                    max_reader::pdf::prepare_ocr().context("Cannot prepare OCR")?;
                }
                eprintln!("Ready for offline use.");
                return Ok(());
            }
            Some(Command::Voices) => {
                for (i, voice) in speech::VOICES.iter().enumerate() {
                    let note = if speech::available(i) {
                        ""
                    } else {
                        " (local checkpoint required)"
                    };
                    println!("{}: {voice} / {}{note}", i + 1, speech::model_name(i));
                }
                return Ok(());
            }
            None => Reader::startup(cli.file, cli.offline),
        }
    };
    if tooling {
        reader.lib.dark = false;
    }
    reader.sidebar = false;
    let spec = AppSpec {
        min_size: Some((650., 510.)),
        poll: Some(Reader::tick),
        on_key: Some(Reader::key),
        scenes: &[
            ("sidebar", |s| s.sidebar = true),
            ("dark", |s| s.lib.dark = true),
            ("shelf", |s| s.panel = reader::Panel::Shelf),
            ("contents", |s| {
                s.panel = reader::Panel::Contents;
                s.browse.headings = Book::Sample.contents();
            }),
            ("voices", |s| s.panel = reader::Panel::Voices),
            ("audiobook", Reader::audiobook_options),
        ],
        ..AppSpec::new("Max Reader", (1100., 790.), Reader::sample, view::window)
    };
    let mut app = App::new(spec)
        .with_state(reader)
        .app_id("dev.jmariasanchez.max-reader")
        .on_open_files(|s, paths, _| s.open_paths(paths))
        .on_quit(|s, _| s.shutdown());
    if !tooling {
        app = app.args([]);
    }
    app.try_run().map_err(anyhow::Error::msg)
}
