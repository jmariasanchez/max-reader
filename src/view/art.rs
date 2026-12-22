use rune::{Color, El, Icon, Shape, canvas_with};

macro_rules! lines { ($($name:ident:$d:literal),*)=>{$(
    pub static $name:Icon=Icon{name:concat!("max-",stringify!($name)),view:24.,body:concat!(r#"<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d=""#,$d,r#""/>"#)};
)*}; }
lines! {
    LOGO:"M2 6v11l10 4 10-4V6M6 4v10m4-7v9m4-10v10m4-13v11",
    LIST:"M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1",
    DOWNLOAD:"M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    SHELF:"M3 4h18v16H3zM9 5v14",
    PLUS:"M4 12h16M12 4v16",
    SEARCH:"M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
    MARK:"M6 21V4q0-1 1-1h10q1 0 1 1v17l-6-4z",
    BACK:"M14 6l-6 6 6 6", FORWARD:"M10 6l6 6-6 6",
    PREV:"M5 5v14m14-14L9 12l10 7z", NEXT:"M19 5v14M5 5l10 7-10 7z",
    WAVE:"M3 10v4M7.5 6v12M12 3v18M16.5 7v10M21 10v4",
    TIMER:"M20 13a8 8 0 1 1-16 0 8 8 0 0 1 16 0M9 2h6M12 9v4l3 1M18 7l2-2",
    NIGHT:"M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11z",
    SUN:"M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0",
    CHECK:"M4 13l5 5L20 6", CLOSE:"M6 6l12 12M6 18L18 6",
    DOWN:"M6 9l6 6 6-6", MINUS:"M4 12h16", BOOK:"M4 4h16v16H4zM8 4v16M12 9h5"
}
pub static PLAY: Icon = Icon {
    name: "max-play",
    view: 24.,
    body: r#"<path fill="currentColor" d="M6 4Q6 2 8 3L21 11Q22 12 21 13L8 21Q6 22 6 20Z"/>"#,
};
pub static PAUSE: Icon = Icon {
    name: "max-pause",
    view: 24.,
    body: r#"<path fill="currentColor" d="M5 4h5v16H5zM14 4h5v16h-5z"/>"#,
};

// The same moonlit crossing appears on the sample's spine and chapter plate.
pub fn crossing() -> El {
    canvas_with(|[w, h], _| {
        let color = Color::srgb;
        let mut art = Shape::new().rect([0., 0., w, h], color(0x133748));
        let x = w * 0.78;
        let y = h * 0.39;
        let r = (h * 0.245).min(w * 0.19);
        let moon = (0..60)
            .map(|i| {
                let t = i as f32 * std::f32::consts::TAU / 60.;
                [x + r * t.cos(), y + r * t.sin()]
            })
            .collect::<Vec<_>>();
        for i in 1..45 {
            let a = w * ((i * 7919 % 227) as f32 / 227.);
            let b = h * ((i * 23 % 151) as f32 / 252.);
            art = art.rect([a, b, 1.25, 1.25], color(0xd5efeb).alpha(0.65));
        }
        art = art.fill(moon, color(0xffce91));
        for (i, c) in [0x30717b, 0x205566, 0x112f41].into_iter().enumerate() {
            let mut ridge = vec![[0., h], [0., h * 0.7]];
            for n in 0..=120 {
                let u = n as f32 / 120.;
                let v = i as f32;
                let z = 0.57
                    + 0.06 * v
                    + 0.055 * (u * 18. + v * 3.).sin()
                    + 0.023 * (u * 48. + 2. * v).cos()
                    + 0.09 * (u * 6. + v).sin();
                ridge.push([u * w, z * h]);
            }
            ridge.push([w, h]);
            art = art.fill(ridge, color(c));
        }
        art = art.rect([0., h * 0.73, w, h * 0.27], color(0x317b82));
        for i in 0..60 {
            let a = w * ((i * 703 % 149) as f32 / 149.);
            let b = h * (0.75 + (i * 97 % 163) as f32 / 700.);
            let shade = if (a - x).abs() < r * 0.8 {
                0xffcf91
            } else {
                0x62afb0
            };
            art = art.rect([a, b, (w - a).min(w * 0.055), 1.2], color(shade).alpha(0.8));
        }
        if w > 300. {
            let x = w * 0.63;
            let y = h * 0.83;
            let dark = color(0x092635);
            art = art
                .fill(
                    vec![
                        [x - 36., y - 8.],
                        [x + 35., y - 8.],
                        [x + 25., y],
                        [x - 30., y],
                    ],
                    dark,
                )
                .rect([x - 24., y - 16., 43., 9.], color(0xe7dfc5))
                .rect([x - 16., y - 21., 22., 5.], dark)
                .rect([x - 9., y - 30., 1.4, 12.], dark);
            for i in 0..7 {
                art = art.rect([x - 21. + i as f32 * 5.7, y - 14., 3.5, 4.], dark);
            }
        }
        art
    })
}
