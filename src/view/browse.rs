use super::*;

pub(super) fn contents(s: &Reader, p: Ink) -> El {
    let state = &s.browse;
    let searching = !state.search.is_empty();
    let n = if searching {
        state.hits.len()
    } else if !state.headings.is_empty() {
        state.headings.len()
    } else if state.message.is_empty() {
        s.page.count
    } else {
        0
    };
    let mut top = row()
        .w_full()
        .center_y()
        .gap(8.)
        .child(serif(
            if searching {
                "Search results"
            } else {
                "Contents"
            },
            25.,
            600.,
            p.body,
        ))
        .child(space());
    if searching {
        top = top.child(
            p.target("show-contents", "Show contents")
                .child(label("Contents", 13., 540., p.accent))
                .on_press(Reader::contents),
        );
    }
    let mut body = col()
        .grow(1.)
        .min_h(0.)
        .w_full()
        .gap(10.)
        .child(
            top.child(
                p.button("close-contents", "Return to book", &CLOSE)
                    .on_press(Reader::close_panel),
            ),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(7.)
                .child(
                    text_input(&s.browse_text, TextStyle::new(14., 400.))
                        .key("book-query")
                        .single_line()
                        .grow(1.)
                        .min_w(0.)
                        .h(38.)
                        .px(12.)
                        .py(10.)
                        .label("Search the whole book")
                        .placeholder("Search the whole book", p.soft)
                        .fill(p.rail)
                        .color(p.body)
                        .radius(8.)
                        .on_edit(|s: &mut Reader| &mut s.browse_text)
                        .on_submit(Reader::search_book),
                )
                .child(
                    p.target("book-search", "Search all sections")
                        .h(38.)
                        .px(13.)
                        .fill(p.accent)
                        .child(icon(&SEARCH, 16.).color(p.inverse))
                        .child(label("Search", 13., 600., p.inverse))
                        .on_press(Reader::search_book),
                ),
        );
    if s.page.kind == "PDF" {
        let scans = state.scans;
        body = body.child(
            p.target("scan-search", "Include image-only pages using OCR")
                .checked(scans)
                .fill(if scans { p.tint } else { p.rail })
                .child(icon(if scans { &CHECK } else { &PLUS }, 14.).color(p.accent))
                .child(label(
                    "Include scans with OCR (slower)",
                    12.5,
                    500.,
                    p.accent,
                ))
                .on_press(|s: &mut Reader, tx: &mut Tx| {
                    s.browse.scans = !s.browse.scans;
                    if !s.browse.search.is_empty() {
                        s.search_book(tx);
                    }
                }),
        );
    }
    let caption = if !state.message.is_empty() {
        state.message.clone()
    } else {
        s.page.title.clone()
    };
    let mut info = row().center_y().w_full().gap(5.).child(
        label(&caption, 13., 500., p.soft)
            .grow(1.)
            .min_w(0.)
            .truncate()
            .help(caption),
    );
    if state.running() {
        info = info.child(
            p.target("stop-search", "Stop search")
                .child(label("Stop", 13., 550., p.accent))
                .on_press(|s: &mut Reader| s.browse.cancel()),
        );
    }
    body = body.child(info).child(p.rule());
    if n == 0 {
        return body;
    }
    body.child(
        col()
            .key("book-list")
            .scroll(Default::default())
            .grow(1.)
            .min_h(0.)
            .w_full()
            .pb(20.)
            .child(
                col()
                    .key("destinations")
                    .w_full()
                    .growth(GrowthSpec::default())
                    .virtual_rows(
                        n,
                        if searching { 95. } else { 49. },
                        |_: &Reader, i| format!("destination-{i}").into(),
                        move |s: &Reader, i| destination(s, i, p),
                    )
                    .virtual_rows_version((&s.page.path, &state.search, state.scans, n)),
            ),
    )
}

fn destination(s: &Reader, i: usize, p: Ink) -> El {
    let search = !s.browse.search.is_empty();
    let (pos, name) = if search {
        let hit = &s.browse.hits[i];
        (hit.pos, hit.snippet.clone())
    } else if let Some((page, name)) = s.browse.headings.get(i) {
        (
            Position {
                page: *page,
                phrase: 0,
            },
            name.clone(),
        )
    } else {
        (
            Position { page: i, phrase: 0 },
            format!("{} {}", s.page.unit(), i + 1),
        )
    };
    let current = pos.page == s.page.index && (!search || pos.phrase == s.player.index());
    let mut title = col().grow(1.).min_w(0.).gap(4.);
    if search {
        title = title
            .child(label(
                format!(
                    "{} {}  ·  Passage {}",
                    s.page.unit(),
                    pos.page + 1,
                    pos.phrase + 1
                ),
                12.,
                580.,
                p.accent,
            ))
            .child(label(&name, 14., 420., p.body).w_full().wrap());
    } else {
        title = title.child(
            label(&name, 14.5, 530., p.body)
                .w_full()
                .truncate()
                .help(name.clone()),
        );
    }
    let mut line = row()
        .role("button")
        .label(name)
        .focusable(true)
        .focus_ring(2., -1., p.accent)
        .cursor(Cursor::Pointer)
        .w_full()
        .py(13.)
        .px(12.)
        .gap(11.)
        .center_y()
        .radius(8.)
        .hover(p.accent.alpha(0.06))
        .checked(current);
    if current {
        line = line.fill(p.tint);
    }
    if !search && !s.browse.headings.is_empty() {
        line = line.child(label(format!("{}", pos.page + 1), 13., 520., p.accent).w(45.));
    }
    line.child(title)
        .child(icon(&FORWARD, 15.).color(p.soft))
        .on_press(move |s: &mut Reader| s.open_result(pos))
}
