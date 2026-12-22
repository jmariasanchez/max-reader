use super::*;
use crate::library::Library;
use std::path::PathBuf;

fn matching(lib: &Library, query: &str) -> Vec<usize> {
    let q = query.trim().to_lowercase();
    let mut indices: Vec<_> = lib
        .books
        .iter()
        .enumerate()
        .filter_map(|(i, b)| {
            (q.is_empty()
                || b.title.to_lowercase().contains(&q)
                || b.path
                    .as_ref()
                    .is_some_and(|path| path.to_string_lossy().to_lowercase().contains(&q)))
            .then_some(i)
        })
        .collect();
    indices.sort_by_key(|&i| !lib.books[i].pinned);
    indices
}

fn locate(tx: &mut Tx, old: PathBuf) {
    let options = rune::FileDialogOptions {
        title: "Locate the moved book".into(),
        ..Default::default()
    }
    .filter("Books", TYPES);
    tx.open_file(options, move |s: &mut Reader, result, _| {
        let path = match result {
            Ok(Some(path)) => path.canonicalize().unwrap_or(path),
            Ok(None) => return,
            Err(e) => {
                s.error = e.to_string();
                return;
            }
        };
        s.relocate(old, path);
    });
}

pub(super) fn shelf(s: &Reader, p: Ink) -> El {
    let indices = matching(&s.lib, &s.shelf_query.text);
    let heading = row()
        .w_full()
        .center_y()
        .gap(10.)
        .child(serif("Library", 27., 600., p.body))
        .child(label(
            format!("{} of {}", indices.len(), s.lib.books.len()),
            13.,
            500.,
            p.soft,
        ))
        .child(space())
        .child(
            p.button("close-shelf", "Close library", &CLOSE)
                .on_press(Reader::close_panel),
        );
    let search = row()
        .w_full()
        .center_y()
        .px(12.)
        .gap(8.)
        .radius(9.)
        .fill(p.rail)
        .child(icon(&SEARCH, 17.).color(p.soft))
        .child(
            text_input(&s.shelf_query, TextStyle::new(14., 420.))
                .key("shelf-query")
                .label("Search library by title or path")
                .single_line()
                .grow(1.)
                .min_w(0.)
                .h(38.)
                .py(10.)
                .color(p.body)
                .placeholder("Search by title or file path", p.soft)
                .on_edit(|s: &mut Reader| {
                    s.forget = None;
                    &mut s.shelf_query
                }),
        );
    let mut list = col()
        .key("shelf-list")
        .grow(1.)
        .min_h(0.)
        .w_full()
        .scroll(Default::default())
        .gap(10.);
    if indices.is_empty() {
        list = list.child(
            label(
                if s.lib.books.is_empty() {
                    "Open a PDF or EPUB to start your library."
                } else {
                    "No books found. Try another title or file name."
                },
                14.,
                450.,
                p.soft,
            )
            .w_full()
            .wrap(),
        );
    } else {
        let version = (&indices, &s.shelf_query.text, &s.forget);
        let rows = col()
            .key("shelf-rows")
            .w_full()
            .growth(GrowthSpec::default())
            .virtual_rows_version(version);
        list = list.child(rows.virtual_rows(
            indices.len(),
            112.,
            |_: &Reader, i| format!("shelf-row-{i}").into(),
            move |s: &Reader, row_index| card(s, indices[row_index], p),
        ));
    }
    col()
        .grow(1.)
        .min_h(0.)
        .w_full()
        .gap(12.)
        .child(heading)
        .child(search)
        .child(list)
}

fn card(s: &Reader, i: usize, p: Ink) -> El {
    let b = &s.lib.books[i];
    let path = b.path.clone();
    let pos = b.pos;
    let source = path.as_ref().map_or_else(
        || "Built-in sample".to_owned(),
        |path| path.display().to_string(),
    );
    let details = col()
        .grow(1.)
        .min_w(0.)
        .gap(4.)
        .child(label(&b.title, 16., 600., p.body).w_full().truncate())
        .child(label(&source, 12., 420., p.soft).w_full().truncate());
    let open = p
        .target(&format!("shelf-book-{i}"), &b.title)
        .help(source)
        .grow(1.)
        .min_w(0.)
        .h(56.)
        .child(details)
        .on_press(move |s: &mut Reader| {
            s.forget = None;
            s.request(path.clone(), pos, false)
        });
    let path = b.path.clone();
    let pin = if b.pinned { "Unpin" } else { "Pin" };
    let toggle = p
        .target(&format!("pin-{i}"), pin)
        .checked(b.pinned)
        .fill(if b.pinned { p.accent } else { p.paper })
        .child(label(
            pin,
            13.,
            600.,
            if b.pinned { p.inverse } else { p.accent },
        ))
        .on_press(move |s: &mut Reader| {
            if let Some(book) = s.lib.books.iter_mut().find(|b| b.path == path) {
                book.pinned = !book.pinned;
                s.save();
            }
        });
    let mut card = col()
        .w_full()
        .px(8.)
        .py(6.)
        .radius(11.)
        .fill(if b.path == s.page.path {
            p.tint
        } else {
            p.rail
        })
        .child(row().w_full().center_y().gap(6.).child(open).child(toggle));
    let mut actions = row()
        .w_full()
        .center_y()
        .gap(4.)
        .child(
            label(
                format!(
                    "{}  ·  {} of {}",
                    b.kind,
                    pos.page.saturating_add(1),
                    b.count
                ),
                12.,
                500.,
                p.soft,
            )
            .px(8.)
            .min_w(0.)
            .truncate(),
        )
        .child(icon(&MARK, 14.).color(p.soft))
        .child(label(b.marks.len().to_string(), 12., 500., p.soft))
        .child(space());
    if let Some(path) = &b.path {
        let old = path.clone();
        let target = path.clone();
        if s.forget.as_ref() == Some(path) {
            card = card.child(
                label(
                    "Forget progress and bookmarks? The file stays on your Mac.",
                    13.,
                    500.,
                    p.body,
                )
                .w_full()
                .px(8.)
                .wrap(),
            );
            actions = row()
                .w_full()
                .center_y()
                .gap(6.)
                .child(space())
                .child(
                    p.target("cancel-forget", "Cancel")
                        .child(label("Cancel", 13., 600., p.body))
                        .on_press(|s: &mut Reader| s.forget = None),
                )
                .child(
                    p.target("confirm-forget", "Confirm forget")
                        .fill(p.accent)
                        .child(label("Forget book", 13., 600., p.inverse))
                        .on_press(move |s: &mut Reader| s.forget_book(&target)),
                );
        } else {
            actions = actions
                .child(
                    p.target(&format!("locate-{i}"), "Locate moved book")
                        .help("Choose the book’s new location")
                        .child(label("Locate", 13., 600., p.accent))
                        .on_press(move |_: &mut Reader, tx: &mut Tx| locate(tx, old.clone())),
                )
                .child(
                    p.target(&format!("forget-{i}"), "Forget book")
                        .child(label("Forget", 13., 600., p.soft))
                        .on_press(move |s: &mut Reader| s.forget = Some(target.clone())),
                );
        }
    }
    col().w_full().pb(10.).child(card.child(actions))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shelf_keeps_original_indices_and_recency_within_pin_groups() {
        let mut lib = Library::default();
        let mut page = max_reader::book::Page::sample();
        for i in 0..4 {
            page.path = Some(format!("Folder/{i}.pdf").into());
            page.title = format!("Title {i}");
            lib.remember(&page, 0);
            lib.books[0].pinned = i % 2 == 0;
        }
        assert_eq!(matching(&lib, ""), [1, 3, 0, 2]);
        assert_eq!(matching(&lib, "  TITLE 3 "), [0]);
        assert_eq!(matching(&lib, "folder/0"), [3]);
        assert_eq!(lib.books[0].title, "Title 3");
    }
}
