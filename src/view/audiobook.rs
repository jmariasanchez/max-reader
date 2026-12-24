use super::*;

pub(super) fn options(s: &Reader, p: Ink) -> El {
    let range = s.audiobook_range();
    let count = s.page.count;
    let current = s.page.index + 1;
    let heading = row()
        .w_full()
        .center_y()
        .child(serif("Developer mode", 25., 600., p.body))
        .child(space())
        .child(
            p.button("close-audiobook", "Close developer mode", &CLOSE)
                .on_press(Reader::close_panel),
        );
    let mut presets = row().w_full().center_y().gap(6.);
    for (key, name, start, end) in [
        ("whole-book", "Whole book", 1, count),
        ("from-here", "From here", current, count),
        (
            "this-section",
            if s.page.kind == "PDF" {
                "This page"
            } else {
                "This chapter"
            },
            current,
            current,
        ),
    ] {
        if (key == "from-here" && (current == 1 || current == count))
            || (key == "this-section" && count == 1)
        {
            continue;
        }
        let selected = range == Some((start, end));
        presets = presets.child(
            p.target(key, name)
                .grow(1.)
                .checked(selected)
                .fill(if selected { p.tint } else { p.rail })
                .child(label(
                    name,
                    13.,
                    550.,
                    if selected { p.accent } else { p.body },
                ))
                .on_press(move |s: &mut Reader| s.set_range(start, end)),
        );
    }
    let field = |value: &rune::TextEdit, key: &'static str, name: &'static str| {
        text_input(value, TextStyle::new(14., 500.))
            .key(key)
            .label(name)
            .single_line()
            .h(36.)
            .grow(1.)
            .min_w(0.)
            .px(10.)
            .py(9.)
            .radius(7.)
            .fill(p.rail)
            .color(p.body)
            .on_submit(Reader::audiobook_dialog)
    };
    let inputs = row()
        .w_full()
        .center_y()
        .gap(10.)
        .child(label(format!("{}s", s.page.unit()), 14., 500., p.body))
        .child(
            field(&s.first_section, "range-start", "First section")
                .on_edit(|s: &mut Reader| &mut s.first_section),
        )
        .child(label("to", 14., 450., p.soft))
        .child(
            field(&s.last_section, "range-end", "Last section")
                .on_edit(|s: &mut Reader| &mut s.last_section),
        )
        .child(label(format!("of {count}"), 14., 450., p.soft));
    let summary = if let Some((first, last)) = range {
        let n = last - first + 1;
        format!(
            "{n} {}{}  ·  {}  ·  {:.1}×",
            s.page.unit().to_lowercase(),
            if n == 1 { "" } else { "s" },
            VOICES[s.lib.voice],
            s.lib.speed as f32 / 100.
        )
    } else {
        format!("Enter a start and end in order, from 1 to {count}.")
    };
    let wav = format!("Export {} as WAV", s.page.unit().to_lowercase());
    col()
        .key("audiobook-options")
        .grow(1.)
        .min_h(0.)
        .w_full()
        .scroll(Default::default())
        .gap(10.)
        .pb(16.)
        .child(heading)
        .child(
            label(
                format!("Audiobook range · {}", s.page.title),
                15.,
                600.,
                p.accent,
            )
            .w_full()
            .truncate()
            .help(s.page.title.clone()),
        )
        .child(presets)
        .child(inputs)
        .child(p.rule())
        .child(
            row()
                .w_full()
                .gap(8.)
                .center_y()
                .child(icon(&WAVE, 18.).color(p.accent))
                .child(label(summary, 14., 520., p.body).grow(1.).min_w(0.).wrap())
                .child(
                    p.target("save-audiobook", "Save audiobook as M4A")
                        .h(40.)
                        .px(14.)
                        .fill(p.accent)
                        .disabled(range.is_none() || s.busy() || s.audio.running())
                        .child(icon(&DOWNLOAD, 16.).color(p.inverse))
                        .child(label("Save M4A", 14., 600., p.inverse))
                        .on_press(Reader::audiobook_dialog),
                ),
        )
        .child(
            p.target("export", &wav)
                .disabled(s.busy() || s.audio.running() || s.page.phrases.is_empty())
                .child(icon(&DOWNLOAD, 16.).color(p.accent))
                .child(label(wav, 13., 550., p.accent))
                .on_press(Reader::export_dialog),
        )
        .child(p.rule())
        .child(model_settings(s, p))
}
