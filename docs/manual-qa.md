# Manual Mac acceptance checks

From the repository root, with Python 3.9+ and both open voices already cached:

```sh
python3 scripts/listening-kit.py "$HOME/Max Reader listening kit"
```

This uses the release app bundle. For the standalone executable, append
`--bin target/release/max-reader`. Choose a **new** directory each time, even
after failure. The script writes `river-bell.epub`, `reuben.m4a` and `zoey.m4a`
offline. It checks positive duration and mono 24 kHz AAC with `afinfo`.
It doesn't play anything or judge speech quality. The following checks are manual.

Record the app build, macOS version, Mac, output device and pass/fail/not tested
per check. For defects, include voice, speed, passage or timestamp and what you heard.

1. **Listen.** At low volume, play each M4A separately. Compare clarity, pacing
   and pronunciation of May 6, 2025, Dr. Bell, $3.50, 8 a.m., June 1 and $4.25.
   Expect “Listen for the bell” then a short break, “The Crossing” and “Two notes
   rang across the water.” Check for clipping, repeats, silence or missing words
   through “Today the river was hers.” Close the player before media-key testing.
2. **Follow along.** Open the EPUB in Max Reader with Command-O. Play from the
   start at 1x with each voice. Check the passage highlight, scrolling and chapter
   counter across the same transition, then verify playback stops at the end.
   Repeat while changing speed and voice. Only the current passage should restart.
3. **Keyboard and VoiceOver.** Without a mouse, use Command-Return to play,
   Space outside fields to pause/resume, Command-[ and Command-] to step,
   Command-B to bookmark and Command-T to open Contents. Escape should dismiss
   the panel. Repeat with VoiceOver, navigating with Control-Option-Left/Right
   and activating with Control-Option-Space. Check labels, play state, position,
   visible focus and focus return. Note unreachable controls or trapped focus.
4. **Media keys.** While playing, switch apps. Check pause, resume, previous
   and next against the displayed passage. Confirm Now Playing shows Max Reader,
   not book details. Record separately if macOS routes keys to another player.
5. **Bluetooth and sleep.** At safe volume switch to headphones, disconnect
   and reconnect. Check the selected output and resume if needed. Sleep and wake
   once playing and once paused. Check position, responsive controls, no overlapping
   streams and no unexpected playback from pause.
6. **Mixed PDF.** With OCR cached, use a known text / image-only / text sequence.
   Follow playback across both boundaries and compare the scan to the transcript.
   Search for a unique scanned phrase with and without **Include scans with OCR**.
   Only the OCR search should find it. Check the result opens the right page.
7. **Upgrade.** In a test account, use the previous release to pin a book,
   bookmark a passage and set voice and speed. Record the last position, quit
   and back up `~/Library/Application Support/max-reader/`. Launch the candidate
   in the same account without clearing data. Verify progress, bookmark jump,
   pin, settings and offline playback, then quit and reopen to confirm persistence.
