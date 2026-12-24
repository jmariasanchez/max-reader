mod art;
mod audiobook;
mod browse;
mod shelf;
use crate::{
    library::Position,
    reader::{Direction, Panel, Reader, TYPES},
};
use art::*;
use max_reader::{
    speech::{VOICES, available, model_name},
    transport::Mode,
};
use rune::{
    Color, Cursor, Cx, El, Family, GrowthSpec, Icon, TextStyle, Tx, col, el, icon, row, text,
    text_input,
};

#[derive(Clone, Copy)]
struct Ink {
    paper: Color,
    rail: Color,
    body: Color,
    soft: Color,
    accent: Color,
    tint: Color,
    edge: Color,
    inverse: Color,
}
impl Ink {
    fn new(dark: bool) -> Self {
        let c = |a, b| Color::srgb(if dark { b } else { a });
        Self {
            paper: c(0xfcfcfe, 0x171c27),
            rail: c(0xf0f3f9, 0x222b3c),
            body: c(0x192339, 0xedf0f8),
            soft: c(0x58657c, 0xaab7cd),
            accent: c(0x3259c3, 0xa5bdff),
            tint: c(0xe3ecff, 0x2b4273),
            edge: c(0xdee3ed, 0x373f50),
            inverse: c(0xffffff, 0x171c27),
        }
    }
    fn target(self, key: &str, name: &str) -> El {
        row()
            .key(key.to_owned())
            .role("button")
            .label(name.to_owned())
            .focusable(true)
            .center()
            .gap(7.)
            .h(34.)
            .px(8.)
            .radius(8.)
            .cursor(Cursor::Pointer)
            .hover(self.body.alpha(0.065))
            .press(self.body.alpha(0.12))
            .press_scale(0.97)
            .focus_ring(2., -1., self.accent)
    }
    fn button(self, key: &str, name: &str, glyph: &'static Icon) -> El {
        self.target(key, name)
            .help(name.to_owned())
            .px(0.)
            .w(34.)
            .child(icon(glyph, 18.).color(self.body))
    }
    fn rule(self) -> El {
        el().h(1.).w_full().fill(self.edge)
    }
}
fn label(value: impl Into<String>, size: f32, weight: f32, color: Color) -> El {
    text(value.into())
        .font(TextStyle::new(size, weight))
        .color(color)
}
fn serif(value: impl Into<String>, size: f32, weight: f32, color: Color) -> El {
    text(value.into())
        .font(
            TextStyle::new(size, weight)
                .family(Family::Named("Georgia"))
                .lh(size * 1.5),
        )
        .color(color)
}
fn space() -> El {
    el().grow(1.)
}
fn sidebar(s: &Reader, p: Ink, width: f32) -> El {
    let heading = |t: &str| label(t, 13., 600., p.soft).px(9.);
    let mut books = col()
        .key("library")
        .grow(1.)
        .min_h(0.)
        .w_full()
        .scroll(Default::default())
        .gap(7.)
        .child(heading("Recent"));
    for (i, b) in s.lib.books.iter().take(8).enumerate() {
        let selected = b.path == s.page.path;
        let path = b.path.clone();
        let pos = b.pos;
        let cover = if b.path.is_none() {
            crossing().size(35., 49.).clip_rounded(3.)
        } else {
            col()
                .size(35., 49.)
                .center()
                .radius(3.)
                .fill(if b.kind == "PDF" {
                    Color::srgb(0x824948)
                } else {
                    Color::srgb(0x365978)
                })
                .child(icon(&BOOK, 19.).color(Color::WHITE))
        };
        let line = col()
            .grow(1.)
            .min_w(0.)
            .gap(5.)
            .child(label(&b.title, 13.5, 600., p.body).w_full().truncate())
            .child(
                label(
                    format!(
                        "{}  ·  {} of {}",
                        b.kind,
                        b.pos.page.saturating_add(1),
                        b.count
                    ),
                    12.,
                    450.,
                    p.soft,
                )
                .w_full()
                .truncate(),
            );
        let mut book = p
            .target(&format!("book-{i}"), &b.title)
            .w_full()
            .h(69.)
            .gap(11.)
            .checked(selected)
            .child(cover)
            .child(line)
            .on_press(move |s: &mut Reader| s.request(path.clone(), pos, false));
        if selected {
            book = book.fill(p.tint);
        }
        books = books.child(book);
    }
    books = books
        .child(el().h(13.))
        .child(p.rule())
        .child(el().h(10.))
        .child(heading("Bookmarks"));
    if let Some(b) = s.lib.entry(&s.page.path) {
        if b.marks.is_empty() {
            books = books.child(
                label(
                    "Press ⌘B to save your place in this book.",
                    13.,
                    400.,
                    p.soft,
                )
                .w_full()
                .px(9.)
                .wrap(),
            );
        } else {
            books = books.child(
                col()
                    .key("marks")
                    .w_full()
                    .growth(GrowthSpec::default())
                    .virtual_rows(
                        b.marks.len(),
                        35.,
                        |_: &Reader, i| format!("mark-{i}").into(),
                        move |s: &Reader, i| bookmark_row(s, i, p),
                    )
                    .virtual_rows_version((&s.page.path, b.marks.len())),
            );
        }
    }
    col()
        .key("rail")
        .w(width)
        .h_full()
        .fill(p.rail)
        .px(15.)
        .pt(19.)
        .pb(16.)
        .gap(if width < 210. { 10. } else { 19. })
        .child(
            p.target("manage", "Library")
                .help("Library (⌘L)")
                .w_full()
                .checked(s.panel == Panel::Shelf)
                .child(icon(&LOGO, 23.).color(p.accent))
                .child(label("Library", 17., 600., p.body))
                .child(space())
                .child(icon(&FORWARD, 16.).color(p.soft))
                .on_press(Reader::shelf),
        )
        .child(
            add_book(p)
                .w_full()
                .h(41.)
                .fill(p.accent)
                .child(icon(&PLUS, 17.).color(p.inverse))
                .child(label("Open book", 14., 600., p.inverse)),
        )
        .child(books)
        .child(p.rule())
        .child(sidebar_actions(s, p))
}

fn add_book(p: Ink) -> El {
    p.target("open", "Open book")
        .help("Open a PDF or EPUB (⌘O)")
        .on_press(Reader::dialog)
}

fn export_audiobook(s: &Reader, p: Ink) -> El {
    p.target("export-audiobook", "Export audiobook")
        .help("Export the whole book as M4A (⌘E)")
        .disabled(s.busy() || s.audio.running())
        .child(icon(&DOWNLOAD, 16.).color(p.accent))
        .child(label("Export audiobook", 13., 550., p.body))
        .on_press(Reader::export_audiobook)
}

fn bookmark_row(s: &Reader, i: usize, p: Ink) -> El {
    let Some(&mark) = s.lib.entry(&s.page.path).and_then(|b| b.marks.get(i)) else {
        return el();
    };
    let t = format!(
        "{} {}  ·  Passage {}",
        s.page.unit(),
        mark.page.saturating_add(1),
        mark.phrase.saturating_add(1)
    );
    p.target(&format!("mark-{i}"), &t)
        .w_full()
        .child(icon(&MARK, 15.).color(p.accent))
        .child(label(t, 12.5, 500., p.body).grow(1.).min_w(0.).truncate())
        .on_press(move |s: &mut Reader| s.open_result(mark))
}
fn sidebar_actions(s: &Reader, p: Ink) -> El {
    col()
        .w_full()
        .gap(2.)
        .child(
            p.target("browse-book", "Contents and search (⌘T)")
                .w_full()
                .child(icon(&LIST, 16.).color(p.accent))
                .child(label("Contents", 13., 550., p.body))
                .child(space())
                .on_press(Reader::contents),
        )
        .child(export_audiobook(s, p).w_full().child(space()))
        .child(developer(s, p))
}
fn developer(s: &Reader, p: Ink) -> El {
    p.target("audiobook", "Developer mode")
        .w_full()
        .help("Custom exports and offline models (⌘U)")
        .checked(s.panel == Panel::Audiobook)
        .disabled(s.busy())
        .child(label("Developer mode", 13., 500., p.soft))
        .child(space())
        .child(icon(&FORWARD, 15.).color(p.soft))
        .on_press(Reader::audiobook_options)
}
fn settings(s: &Reader, p: Ink) -> El {
    let mut options = col()
        .w_full()
        .grow(1.)
        .min_h(0.)
        .gap(16.)
        .scroll(Default::default())
        .child(
            row()
                .w_full()
                .center_y()
                .child(serif("Reading settings", 26., 600., p.body))
                .child(space())
                .child(
                    p.button("close-settings", "Close settings", &CLOSE)
                        .on_press(Reader::close_panel),
                ),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(10.)
                .child(label("Text size", 15., 550., p.body))
                .child(space())
                .child(
                    p.button("smaller", "Smaller text (⌘−)", &MINUS)
                        .fill(p.rail)
                        .disabled(s.lib.size == 15)
                        .on_press(|s: &mut Reader| s.text_size(-2)),
                )
                .child(label(format!("{} pt", s.lib.size), 14., 550., p.body))
                .child(
                    p.button("larger", "Larger text (⌘+)", &PLUS)
                        .fill(p.rail)
                        .disabled(s.lib.size == 31)
                        .on_press(|s: &mut Reader| s.text_size(2)),
                ),
        )
        .child(
            serif(
                "The ferry slipped its ropes and began the short journey across the sound.",
                s.lib.size as f32,
                400.,
                p.body,
            )
            .w_full()
            .wrap(),
        );
    if !s.sidebar {
        options = options.child(p.rule()).child(developer(s, p));
    }
    options
}
fn header(s: &Reader, p: Ink, narrow: bool) -> El {
    let marked = s.lib.entry(&s.page.path).is_some_and(|b| {
        b.marks.contains(&Position {
            page: s.page.index,
            phrase: s.player.index(),
        })
    });
    let mut bar = row()
        .w_full()
        .h(51.)
        .px(if narrow { 9. } else { 21. })
        .center_y()
        .gap(4.)
        .window_drag()
        .child(
            p.button("sidebar", "Show or hide sidebar", &SHELF)
                .on_press(|s: &mut Reader| s.sidebar = !s.sidebar),
        );
    if !s.sidebar {
        bar = bar
            .child(
                p.target("manage", "Library")
                    .child(label("Library", 13., 600., p.body))
                    .on_press(Reader::shelf),
            )
            .child(
                add_book(p)
                    .fill(p.tint)
                    .child(icon(&PLUS, 16.).color(p.accent))
                    .child(label("Open book", 13., 600., p.accent)),
            );
    }
    bar = bar.child(space()).child(
        p.button("search", "Find in section (⌘F)", &SEARCH)
            .on_press(Reader::find),
    );
    bar = bar.child(
        p.button(
            "bookmark",
            if marked {
                "Remove bookmark"
            } else {
                "Add bookmark (⌘B)"
            },
            if marked { &CHECK } else { &MARK },
        )
        .checked(marked)
        .on_press(Reader::bookmark),
    );
    if !s.sidebar {
        bar = bar.child(export_audiobook(s, p));
    }
    bar.child(
        p.button(
            "theme",
            "Switch reading theme",
            if s.lib.dark { &SUN } else { &NIGHT },
        )
        .on_press(|s: &mut Reader| {
            s.lib.dark = !s.lib.dark;
            s.save();
        }),
    )
    .child(
        p.target("settings", "Reading settings")
            .help("Reading settings")
            .checked(s.panel == Panel::Settings)
            .child(serif("Aa", 18., 500., p.body))
            .on_press(|s: &mut Reader| {
                let open = s.panel != Panel::Settings;
                s.close_panel();
                if open {
                    s.panel = Panel::Settings;
                }
            }),
    )
}
fn find(s: &Reader, p: Ink) -> El {
    row()
        .w_full()
        .px(20.)
        .h(48.)
        .center_y()
        .gap(7.)
        .child(icon(&SEARCH, 17.).color(p.soft))
        .child(
            text_input(&s.query, TextStyle::new(14., 420.))
                .key("query")
                .label("Search this section")
                .single_line()
                .grow(1.)
                .h(34.)
                .py(8.)
                .px(8.)
                .radius(6.)
                .color(p.body)
                .fill(p.rail)
                .placeholder("Find text", p.soft)
                .on_edit(|s: &mut Reader| &mut s.query)
                .on_submit(|s: &mut Reader, _| s.find_next()),
        )
        .child(
            p.target("find-next", "Next match")
                .child(label("Find next", 13., 600., p.accent))
                .on_press(Reader::find_next),
        )
        .child(
            p.target("find-all", "Search all sections")
                .child(label("Whole book", 13., 600., p.accent))
                .on_press(Reader::search_book),
        )
        .child(
            p.button("close-find", "Close search", &CLOSE)
                .on_press(|s: &mut Reader| s.panel = Panel::Reading),
        )
}
fn passage(s: &Reader, i: usize, p: Ink) -> El {
    let active = i == s.player.index();
    let size = s.lib.size as f32;
    let mut line = row()
        .w_full()
        .px(13.)
        .py(7.)
        .gap(10.)
        .radius(8.)
        .role("button")
        .label(format!("Passage {}: {}", i + 1, s.page.phrases[i]))
        .focusable(true)
        .focus_ring(2., -1., p.accent)
        .checked(active)
        .cursor(Cursor::Pointer)
        .hover(p.accent.alpha(0.06))
        .child(col().size(17., size * 1.5).center().child(if active {
            icon(&WAVE, 17.).color(p.accent)
        } else {
            el()
        }))
        .child(
            serif(&s.page.phrases[i], size, 400., p.body)
                .wrap()
                .grow(1.)
                .min_w(0.),
        )
        .on_press(move |s: &mut Reader| s.seek(i));
    if active {
        line = line.fill(p.tint);
    }
    line
}
fn transcript(s: &Reader, p: Ink, compact: bool) -> El {
    let n = s.page.phrases.len();
    let mut list = col()
        .key("transcript")
        .grow(1.)
        .min_h(0.)
        .w_full()
        .scroll(Default::default())
        .pb(35.);
    list = list.child(
        col()
            .w_full()
            .px(if compact { 14. } else { 40. })
            .pt(if compact { 5. } else { 20. })
            .pb(13.)
            .gap(4.)
            .child(
                label(&s.page.title, 14., 560., p.accent)
                    .w_full()
                    .truncate()
                    .help(s.page.title.clone()),
            )
            .child(
                serif(&s.page.label, if compact { 23. } else { 30. }, 600., p.body)
                    .w_full()
                    .truncate()
                    .help(s.page.label.clone()),
            ),
    );
    if let Some(error) = &s.page.read_error {
        return list.child(
            col()
                .w_full()
                .px(16.)
                .gap(14.)
                .child(label(error, 15., 450., p.body).w_full().wrap())
                .child(
                    p.target("retry", "Retry this section")
                        .child(label("Try again", 14., 600., p.accent))
                        .disabled(s.busy())
                        .on_press(|s: &mut Reader| s.go(s.page.index)),
                ),
        );
    }
    if n == 0 {
        return list.child(
            label(
                format!("No readable text on this {}.", s.page.unit().to_lowercase()),
                15.,
                450.,
                p.soft,
            )
            .w_full()
            .px(16.)
            .wrap(),
        );
    }
    list.child(
        col()
            .key("passages")
            .w_full()
            .growth(GrowthSpec::default())
            .virtual_rows(
                n,
                s.lib.size as f32 * 3. + 14.,
                |_: &Reader, i| format!("line-{i}").into(),
                move |s: &Reader, i| passage(s, i, p),
            )
            .virtual_rows_version((&s.page.path, s.page.index, n, s.lib.size)),
    )
}
fn voices(s: &Reader, p: Ink, compact: bool) -> El {
    let title = row()
        .w_full()
        .center_y()
        .child(serif("Reading voice", 27., 600., p.body))
        .child(space())
        .child(
            p.button("close-voices", "Close voices", &CLOSE)
                .on_press(Reader::close_panel),
        );
    let intro = "Choose a voice or play a preview. Speech runs on this Mac.";
    let mut list = col()
        .key("voices")
        .grow(1.)
        .min_h(0.)
        .w_full()
        .scroll(Default::default())
        .gap(if compact { 7. } else { 12. })
        .child(title)
        .child(label(intro, 14., 420., p.soft).w_full().wrap());
    for (i, name) in VOICES.iter().enumerate() {
        if !available(i) {
            continue;
        }
        let selected = i == s.lib.voice;
        let mut button = p
            .target(&format!("voice-{i}"), name)
            .grow(1.)
            .min_w(0.)
            .h(if compact { 44. } else { 56. })
            .px(if compact { 10. } else { 17. })
            .gap(if compact { 9. } else { 14. })
            .checked(selected)
            .fill(if selected { p.tint } else { p.rail })
            .child(icon(&WAVE, 21.).color(p.accent))
            .child(label(*name, 15., 600., p.body))
            .child(space());
        if selected {
            button = button.child(icon(&CHECK, 18.).color(p.accent));
        }
        let playing = s.preview == Some(i);
        let preview = if playing {
            "Stop preview".into()
        } else {
            format!("Preview {name}")
        };
        list = list.child(
            row()
                .w_full()
                .center_y()
                .gap(10.)
                .child(button.on_press(move |s: &mut Reader| s.change_voice(i)))
                .child(
                    p.target(&format!("preview-{i}"), &preview)
                        .size(40., 40.)
                        .px(0.)
                        .radius(20.)
                        .fill(if playing { p.accent } else { p.rail })
                        .disabled(s.busy())
                        .help(preview)
                        .child(
                            icon(if playing { &CLOSE } else { &PLAY }, 18.).color(if playing {
                                p.inverse
                            } else {
                                p.accent
                            }),
                        )
                        .on_press(move |s: &mut Reader| s.preview_voice(i)),
                ),
        );
    }
    list
}
fn model_settings(s: &Reader, p: Ink) -> El {
    let cached = (0..2).filter(|&i| max_reader::speech::cached(i)).count();
    let mut list = col().w_full().gap(10.).child(label(
        format!("Voice model: {}", model_name(s.lib.voice)),
        14.,
        550.,
        p.body,
    ));
    let offline = s.force_offline || s.lib.cache_only;
    let mode = if s.force_offline {
        "Offline only (locked by --offline)"
    } else if offline {
        "Offline only · Allow downloads"
    } else {
        "Model downloads allowed · Go offline"
    };
    list = list.child(
        p.target("offline", mode)
            .disabled(s.force_offline)
            .checked(offline)
            .fill(if offline { p.tint } else { p.rail })
            .child(icon(if offline { &CHECK } else { &DOWNLOAD }, 15.).color(p.accent))
            .child(label(mode, 13., 550., p.accent))
            .help("Offline mode prevents new model downloads. Ongoing transfers may finish.")
            .on_press(|s: &mut Reader| {
                if !s.force_offline {
                    s.lib.cache_only = !s.lib.cache_only;
                    if s.lib.cache_only && s.audio.needs_download() {
                        s.audio.dismiss();
                    }
                    max_reader::set_cache_only(s.lib.cache_only);
                    s.save();
                }
            }),
    );
    let title = if cached == 2 || offline {
        "Verify offline voices"
    } else {
        "Download both voices"
    };
    list = list.child(
        row()
            .w_full()
            .center_y()
            .gap(6.)
            .child(label(format!("{cached} of 2 cached"), 13., 500., p.soft))
            .child(space())
            .child(
                p.target("prepare", title)
                    .fill(p.tint)
                    .disabled(s.audio.running())
                    .child(label(title, 13., 600., p.accent))
                    .on_press(|s: &mut Reader| s.audio.prepare()),
            ),
    );
    let scans = max_reader::pdf::ocr_cached();
    let action = if scans || offline {
        "Verify scan models"
    } else {
        "Download scan models"
    };
    list = list.child(
        row()
            .w_full()
            .center_y()
            .gap(6.)
            .child(label(
                if scans {
                    "PDF scans cached"
                } else {
                    "PDF scans  ·  6.3 MB"
                },
                13.,
                500.,
                p.soft,
            ))
            .child(space())
            .child(
                p.target("prepare-scans", action)
                    .fill(p.tint)
                    .disabled(s.audio.running())
                    .child(label(action, 13., 600., p.accent))
                    .on_press(|s: &mut Reader| s.audio.prepare_scans()),
            ),
    );
    if !available(2) {
        let note = "Nine more voices are available with a local Phonon 4.5M checkpoint for personal use. See the README for setup.";
        list = list.child(label(note, 13., 420., p.soft).w_full().wrap());
    }
    list
}
fn paging(s: &Reader, p: Ink) -> El {
    let unit = s.page.unit().to_lowercase();
    let previous = format!("Previous {unit}");
    let next = format!("Next {unit}");
    let first = s.busy() || s.page.index == 0;
    let last = s.busy() || s.page.index + 1 >= s.page.count;
    let back_color = if first { p.soft.alpha(0.6) } else { p.body };
    let next_color = if last { p.soft.alpha(0.6) } else { p.body };
    let (title, button) = if s.playing() {
        ("Pause", &PAUSE)
    } else {
        ("Play", &PLAY)
    };
    row()
        .items_start()
        .gap(14.)
        .child(
            p.target("back", &previous)
                .help(format!("{previous} (⇧←)"))
                .size(110., 48.)
                .radius(13.)
                .fill(p.rail)
                .disabled(first)
                .child(icon(&BACK, 20.).color(back_color))
                .child(label("Previous", 15., 600., back_color))
                .on_press(|s: &mut Reader| s.turn(Direction::Backward)),
        )
        .child(
            p.target("play", title)
                .help("Play or pause (Space)")
                .size(56., 56.)
                .px(0.)
                .radius(28.)
                .fill(p.accent)
                .child(icon(button, 26.).color(p.inverse))
                .on_press(Reader::toggle),
        )
        .child(
            p.target("forward", &next)
                .help(format!("{next} (⇧→)"))
                .size(110., 48.)
                .radius(13.)
                .fill(p.rail)
                .disabled(last)
                .child(label("Next", 15., 600., next_color))
                .child(icon(&FORWARD, 20.).color(next_color))
                .on_press(|s: &mut Reader| s.turn(Direction::Forward)),
        )
}
fn location(s: &Reader, p: Ink) -> El {
    let mut line = row().center_y().gap(5.);
    if !s.sidebar {
        line = line.child(
            p.button("browse-book", "Contents and search (⌘T)", &LIST)
                .on_press(Reader::contents),
        );
    }
    line.child(label(s.page.unit(), 13., 500., p.soft))
        .child(
            text_input(&s.jump, TextStyle::new(13., 600.))
                .key("jump")
                .label(format!("Go to {}", s.page.unit().to_lowercase()))
                .single_line()
                .h(29.)
                .w(50.)
                .px(6.)
                .py(6.)
                .radius(6.)
                .fill(p.rail)
                .color(p.body)
                .on_edit(|s: &mut Reader| &mut s.jump)
                .on_submit(Reader::submit_jump),
        )
        .child(label(format!("of {}", s.page.count), 13., 500., p.soft))
}
fn player(s: &Reader, p: Ink, width: f32) -> El {
    let n = s.page.phrases.len();
    let i = s.player.index();
    let fraction = if s.player.mode() == Mode::Ended {
        1.
    } else {
        i as f32 / n.max(1) as f32
    };
    let tight = width < 760.;
    let mut control = row().center_y().gap(if tight { 2. } else { 4. });
    let voice = p
        .target("choose-voice", "Choose voice")
        .checked(s.panel == Panel::Voices)
        .child(icon(&WAVE, 19.).color(p.accent));
    let min_label_width = if tight { 540. } else { 930. };
    let voice = if width < min_label_width {
        voice
    } else {
        voice
            .child(label(VOICES[s.lib.voice], 13., 550., p.body))
            .child(icon(&DOWN, 13.).color(p.soft))
    };
    control = control
        .child(voice.on_press(|s: &mut Reader| {
            let open = s.panel != Panel::Voices;
            s.close_panel();
            if open {
                s.panel = Panel::Voices;
            }
        }))
        .child(
            p.button("slower", "Slower", &MINUS)
                .w(26.)
                .disabled(s.lib.speed == 50)
                .on_press(|s: &mut Reader| s.change_speed(-10)),
        )
        .child(
            p.target("speed", "Reset speed")
                .px(0.)
                .w(42.)
                .child(label(
                    format!("{:.1}×", s.lib.speed as f32 / 100.),
                    13.,
                    600.,
                    p.body,
                ))
                .on_press(|s: &mut Reader| s.change_speed(100 - s.lib.speed as i16)),
        )
        .child(
            p.button("faster", "Faster", &PLUS)
                .w(26.)
                .disabled(s.lib.speed == 250)
                .on_press(|s: &mut Reader| s.change_speed(10)),
        );
    let timer = p
        .target("timer", "Sleep timer")
        .px(4.)
        .help("Sleep timer: 15, 30, 60 minutes or off")
        .child(icon(&TIMER, 18.).color(p.soft));
    control = control.child(
        if s.minutes() > 0 {
            timer.child(label(format!("{}m", s.minutes()), 12., 520., p.accent))
        } else {
            timer
        }
        .on_press(Reader::sleep),
    );
    let progress = row()
        .key("progress")
        .h(22.)
        .grow(1.)
        .min_w(0.)
        .center_y()
        .cursor(Cursor::Pointer)
        .label("Seek in section")
        .help("Jump to a passage")
        .child(
            row()
                .w_full()
                .h(5.)
                .radius(3.)
                .fill(p.edge)
                .child(el().w_frac(fraction).h(5.).radius(3.).fill(p.accent)),
        )
        .on_press(|s: &mut Reader, tx: &mut Tx| {
            if let Some(pt) = tx.press_point() {
                s.seek((pt.x / pt.w * s.page.phrases.len() as f32) as usize);
            }
        });
    let info = if s.busy() || !s.status.is_empty() {
        s.status.clone()
    } else {
        let seconds = s.page.seconds_left(i, s.lib.speed);
        if seconds == 0 || s.player.mode() == Mode::Ended || tight && s.previous_place.is_some() {
            String::new()
        } else {
            let time = if seconds < 60 {
                "<1 min".to_string()
            } else if seconds < 3600 {
                format!("~{} min", seconds.div_ceil(60))
            } else {
                format!("~{}h {}m", seconds / 3600, seconds % 3600 / 60)
            };
            format!("{time} left")
        }
    };
    let mut timeline = row().w_full().center_y().gap(5.);
    if s.previous_place.is_some() && !s.busy() {
        timeline = timeline.child(
            p.target("return-place", "Return to previous place (⌘J)")
                .h(22.)
                .px(4.)
                .child(icon(&BACK, 14.).color(p.accent))
                .child(label("Jump back", 12., 550., p.accent))
                .on_press(Reader::return_to_place),
        );
    }
    if !s.busy() && s.panel == Panel::Reading && !s.browse.hits.is_empty() {
        timeline = timeline.child(
            p.target("return-results", "Return to search results (⌘G)")
                .h(22.)
                .px(4.)
                .child(icon(&SEARCH, 14.).color(p.accent))
                .child(label("Results", 12., 550., p.accent))
                .on_press(Reader::show_results),
        );
    }
    timeline = timeline
        .child(
            p.button("previous", "Previous passage", &PREV)
                .disabled(i == 0 && s.page.index == 0)
                .on_press(|s: &mut Reader| s.step(false)),
        )
        .child(progress)
        .child(
            p.button("next", "Next passage", &NEXT)
                .disabled(i + 1 >= n && s.page.index + 1 >= s.page.count)
                .on_press(|s: &mut Reader| s.step(true)),
        );
    if !info.is_empty() {
        timeline = timeline.child(
            label(&info, 12., 500., p.soft)
                .help(format!(
                    "{} · Estimated from the current passage in this {}",
                    info,
                    s.page.unit().to_lowercase()
                ))
                .max_w(if tight { 148. } else { 300. })
                .truncate(),
        );
    }
    let bar = col()
        .w_full()
        .items_center()
        .pb(if tight { 6. } else { 16. })
        .gap(4.)
        .child(timeline);
    let place = location(s, p);
    if tight {
        bar.child(paging(s, p)).child(
            row()
                .w_full()
                .center_y()
                .child(place)
                .child(space())
                .child(control),
        )
    } else {
        let side = (width - 304.) / 2.;
        bar.child(
            row()
                .w_full()
                .center_y()
                .child(row().w(side).child(place))
                .child(paging(s, p))
                .child(row().w(side).child(space()).child(control)),
        )
    }
}
pub fn window(s: &Reader, cx: &mut Cx<Reader>) -> El {
    let p = Ink::new(s.lib.dark);
    let (w, h) = cx.window_size();
    let rail = if !s.sidebar {
        0.
    } else if w < 860. {
        197.
    } else {
        242.
    };
    let width = (w - rail - 38.).clamp(370., 720.);
    let player_width = (w - rail - 38.).min(980.);
    let mut root = row()
        .key("window")
        .w_full()
        .h_full()
        .fill(p.paper)
        .accepts_drag(|_: &Reader, paths| paths.len() == 1)
        .accepts_extensions(TYPES)
        .on_drop_hover(|s: &mut Reader, over, _| s.dropping = over)
        .on_drop_files(|s: &mut Reader, paths, _| {
            s.dropping = false;
            s.open_paths(paths);
        })
        .on_drop_rejected(|s: &mut Reader, _, _| {
            s.error = "Drop a single PDF or EPUB file.".into()
        });
    if s.sidebar {
        root = root
            .child(sidebar(s, p, rail))
            .child(el().w(1.).h_full().fill(p.edge));
    }
    let mut main = col()
        .grow(1.)
        .min_w(0.)
        .h_full()
        .items_center()
        .child(header(s, p, width < 560.))
        .child(p.rule());
    if s.panel == Panel::Find {
        main = main.child(find(s, p));
    }
    if !s.audio.message.is_empty() {
        let action = if s.audio.running() {
            "Cancel"
        } else {
            "Dismiss"
        };
        let mut strip = row()
            .w_full()
            .px(17.)
            .gap(8.)
            .center_y()
            .fill(p.tint)
            .child(
                label(&s.audio.message, 13., 500., p.body)
                    .min_w(0.)
                    .grow(1.)
                    .truncate()
                    .help(s.audio.message.clone()),
            );
        if s.audio.needs_download() {
            strip = strip.child(
                p.target("confirm-download", "Download voice and export")
                    .child(label("Download & export", 13., 600., p.accent))
                    .on_press(|s: &mut Reader| s.audio.confirm_download()),
            );
        }
        main = main.child(
            strip.child(
                p.target("audio-action", action)
                    .disabled(s.audio.cancelling)
                    .child(label(action, 13., 600., p.accent))
                    .on_press(|s: &mut Reader| s.audio.dismiss()),
            ),
        );
    }
    if !s.error.is_empty() {
        main = main.child(
            row()
                .w_full()
                .px(17.)
                .gap(8.)
                .center_y()
                .fill(p.tint)
                .child(
                    label(&s.error, 13., 500., p.body)
                        .min_w(0.)
                        .grow(1.)
                        .truncate()
                        .help(s.error.clone()),
                )
                .child(
                    p.button("clear-error", "Dismiss", &CLOSE)
                        .on_press(|s: &mut Reader| s.error.clear()),
                ),
        );
    }
    let body = if s.dropping {
        col().grow(1.).w_full().center().fill(p.tint).child(label(
            "Drop to open",
            21.,
            600.,
            p.accent,
        ))
    } else if s.panel == Panel::Audiobook {
        audiobook::options(s, p)
    } else if s.panel == Panel::Shelf {
        shelf::shelf(s, p)
    } else if s.panel == Panel::Contents {
        browse::contents(s, p)
    } else if s.panel == Panel::Voices {
        voices(s, p, h < 650.)
    } else if s.panel == Panel::Settings {
        settings(s, p)
    } else {
        transcript(s, p, h < 650.)
    };
    main = main
        .child(
            col()
                .w(width)
                .pt(if h < 650. { 6. } else { 23. })
                .grow(1.)
                .min_h(0.)
                .child(body),
        )
        .child(p.rule())
        .child(col().w(player_width).child(player(s, p, player_width)));
    if s.panel != Panel::Reading {
        // A focused text field consumes Escape before the window key handler.
        root = root.on_escape(|s: &mut Reader, tx| {
            s.close_panel();
            tx.blur();
        });
    }
    root.child(main)
}
