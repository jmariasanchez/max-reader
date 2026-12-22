use hegel::{TestCase, generators as gs};
use max_reader::transport::{
    Mode::{self, *},
    Transport,
};

fn state(t: &Transport) -> (Mode, usize, u64) {
    (t.mode(), t.index(), t.token())
}

#[derive(Clone, Debug)]
enum Command {
    Play,
    Pause,
    Stop,
    Seek,
    Load,
    Complete,
    Delayed,
}

#[hegel::test]
fn transport_command_traces(tc: TestCase) {
    use Command::*;
    let mut len = tc.draw(gs::integers::<usize>().max_value(8));
    let start = tc.draw(gs::integers::<usize>());
    let mut t = Transport::new(len, start);
    let mut expected = (Idle, start.min(len.saturating_sub(1)), 0);
    assert_eq!(state(&t), expected);
    let commands = tc.draw(
        gs::vecs(gs::tuples!(
            gs::sampled_from(vec![Play, Pause, Stop, Seek, Load, Complete, Delayed]),
            gs::integers::<usize>().max_value(12),
            gs::integers::<usize>().max_value(8)
        ))
        .min_size(1)
        .max_size(128),
    );
    for (cmd, arg, n) in commands {
        let (m, i, g) = expected;
        expected = match cmd {
            Play => {
                t.play();
                match m {
                    Idle if len > 0 => (Playing, i, g + 1),
                    Ended => (Playing, 0, g + 1),
                    Paused => (Playing, i, g),
                    _ => expected,
                }
            }
            Pause => {
                t.pause();
                (if m == Playing { Paused } else { m }, i, g)
            }
            Stop => {
                t.stop();
                (Idle, i, g + 1)
            }
            Seek => {
                t.seek(arg);
                (
                    if m == Ended { Idle } else { m },
                    arg.min(len.saturating_sub(1)),
                    g + 1,
                )
            }
            Load => {
                t.load(n, arg);
                len = n;
                (Idle, arg.min(n.saturating_sub(1)), g + 1)
            }
            Complete => {
                t.finished(g);
                match m {
                    Playing if i == len - 1 => (Ended, i, g + 1),
                    Playing => (Playing, i + 1, g + 1),
                    _ => expected,
                }
            }
            Delayed => {
                t.finished(if g == 0 { u64::MAX } else { arg as u64 % g });
                expected
            }
        };
        assert_eq!(state(&t), expected, "after {cmd:?}({arg}, {n})");
    }
}

#[hegel::test]
fn transport_pause_seek_switch_and_drain(tc: TestCase) {
    let len = tc.draw(gs::integers::<usize>().min_value(1).max_value(64));
    let target = tc.draw(gs::integers::<usize>().max_value(len - 1));
    let mut t = Transport::new(len, usize::MAX);
    t.play();
    let first = t.token();
    t.pause();
    t.finished(first);
    assert_eq!(state(&t), (Paused, len - 1, first));
    t.seek(target);
    let reserved = t.token();
    assert!(reserved > first);
    t.play();
    t.finished(first);
    assert_eq!(state(&t), (Playing, target, reserved));
    t.load(len, target);
    t.play();
    let switched = t.token();
    assert!(switched > reserved);
    t.finished(reserved);
    assert_eq!(state(&t), (Playing, target, switched));
    for i in target..len {
        assert_eq!((t.mode(), t.index()), (Playing, i));
        let request = t.token();
        t.pause();
        t.play();
        t.finished(request);
        let after = state(&t);
        t.finished(request);
        assert_eq!(state(&t), after);
    }
    assert_eq!((t.mode(), t.index()), (Ended, len - 1));
    t.play();
    assert_eq!((t.mode(), t.index()), (Playing, 0));
}
