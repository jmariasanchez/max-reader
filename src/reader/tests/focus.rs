use super::*;

#[test]
fn focused_reader_keeps_page_turns_beside_play_and_settings_out_of_the_way() {
    for size in [(650., 510.), (800., 600.), (1100., 790.)] {
        let mut rt = ui(size);
        rt.click("sidebar");
        assert!(!rt.state.sidebar);
        let (x, y) = rt.find("play").unwrap();
        assert!((x - size.0 / 2.).abs() < 2. && y > size.1 - 100.);
        for (name, left) in [("back", true), ("forward", false)] {
            let (tx, ty) = rt.find(name).unwrap();
            assert_eq!(tx < x, left);
            assert!((y - ty).abs() < 6.);
        }
        for (key, page) in [(Key::Right, 1), (Key::Left, 0)] {
            rt.key(KeyEvent {
                key,
                mods: rune::Mods {
                    shift: true,
                    ..Default::default()
                },
            });
            rt.frame(0.016);
            settle(&mut rt);
            assert_eq!(rt.state.page.index, page);
            assert_eq!(rt.find("play"), Some((x, y)));
        }
        assert!(rt.find("audiobook").is_none());
        rt.click("settings");
        let size_before = rt.state.lib.size;
        rt.click("larger");
        assert_eq!(rt.state.lib.size, size_before + 2);
        rt.click("audiobook");
        assert!(rt.state.panel == Panel::Audiobook);
        rt.click("close-audiobook");
        rt.click("browse-book");
        assert!(rt.state.panel == Panel::Contents);
    }
}
