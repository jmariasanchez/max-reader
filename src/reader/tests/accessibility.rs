use super::*;
use rune::accesskit::{Action, Role};

fn key(rt: &mut Runtime<Reader>, key: Key) {
    let mods = rune::Mods {
        cmd: matches!(key, Key::Command(_)),
        ..Default::default()
    };
    rt.key(KeyEvent { key, mods });
    rt.frame(0.016);
}

fn named(rt: &Runtime<Reader>, name: &str) {
    let tree = rt.accessibility_tree();
    assert!(
        tree.nodes
            .iter()
            .any(|(_, node)| node.label() == Some(name)),
        "missing accessible name: {name}"
    );
}

#[test]
fn keyboard_navigation_and_panel_dismissal() {
    let mut rt = ui((650., 510.));
    key(&mut rt, Key::Command(']'));
    assert_eq!(rt.state.player.index(), 1);
    key(&mut rt, Key::Command('b'));
    named(&rt, "Remove bookmark");
    key(&mut rt, Key::Command('['));
    assert_eq!(rt.state.player.index(), 0);
    named(&rt, "Add bookmark (⌘B)");
    for (shortcut, panel, label) in [
        ('l', Panel::Shelf, "Search library by title or path"),
        ('t', Panel::Contents, "Search the whole book"),
        ('u', Panel::Audiobook, "Save audiobook as M4A"),
        ('f', Panel::Find, "Search this section"),
    ] {
        key(&mut rt, Key::Command(shortcut));
        assert!(rt.state.panel == panel, "shortcut: {shortcut}");
        named(&rt, label);
        key(&mut rt, Key::Escape);
        assert!(rt.state.panel == Panel::Reading, "escape after {shortcut}");
    }
}

#[test]
fn accessible_player_actions_without_pointer() {
    for size in [(650., 510.), (1100., 790.)] {
        let mut rt = ui(size);
        let tree = rt.accessibility_tree();
        for name in [
            "Open book",
            "Play",
            "Choose voice",
            "Next passage",
            "Faster",
            "Sleep timer",
        ] {
            assert!(
                tree.nodes
                    .iter()
                    .any(|(_, node)| node.role() == Role::Button
                        && node.label() == Some(name)
                        && node.supports_action(Action::Click)),
                "missing accessible button: {name}"
            );
        }
        assert!(rt.accessibility_action("next", Action::Click, None));
        rt.frame(0.016);
        assert_eq!(rt.state.player.index(), 1);
        assert!(rt.accessibility_action("choose-voice", Action::Click, None));
        rt.frame(0.016);
        named(&rt, "Close voices");
        assert!(rt.state.panel == Panel::Voices);
    }
}
