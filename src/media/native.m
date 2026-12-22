#import <MediaPlayer/MediaPlayer.h>

// Command handlers may run off the UI thread, even during teardown. Each
// playback session has its own bounded queue, never reused after stop.
@interface MaxReaderMedia : NSObject {
@public
    NSArray<MPRemoteCommand *> *commands;
    id targets[5];
    MPNowPlayingInfoCenter *info;
    uint8_t events[32];
    NSUInteger count;
    BOOL active;
}
@end
@implementation MaxReaderMedia
@end

static void stop(MaxReaderMedia *session) {
    @synchronized (session) { session->active = NO; }
    for (NSUInteger i = 0; i < 5; i++) {
        if (!session->targets[i]) continue;
        @try { [session->commands[i] removeTarget:session->targets[i]]; }
        @catch (NSException *e) {}
    }
    @try { session->info.playbackState = MPNowPlayingPlaybackStateStopped; }
    @catch (NSException *e) {}
    @try { session->info.nowPlayingInfo = nil; }
    @catch (NSException *e) {}
}

void *reader_media_open(void) {
    @autoreleasepool {
        MaxReaderMedia *session = [MaxReaderMedia new];
        @try {
            MPRemoteCommandCenter *center = MPRemoteCommandCenter.sharedCommandCenter;
            MPNowPlayingInfoCenter *info = MPNowPlayingInfoCenter.defaultCenter;
            if (!center || !info) return NULL;
            // One-based IDs match Media::poll. Zero means no pending event.
            session->commands = @[center.playCommand, center.pauseCommand, center.togglePlayPauseCommand,
                                  center.nextTrackCommand, center.previousTrackCommand];
            __weak MaxReaderMedia *weakSession = session;
            for (NSUInteger i = 0; i < session->commands.count; i++) {
                session->targets[i] = [session->commands[i] addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
                    (void)event;
                    MaxReaderMedia *s = weakSession;
                    @synchronized (s) {
                        if (!s || !s->active || s->count == sizeof(s->events))
                            return MPRemoteCommandHandlerStatusCommandFailed;
                        s->events[s->count++] = (uint8_t)(i + 1);
                        return MPRemoteCommandHandlerStatusSuccess;
                    }
                }];
                if (!session->targets[i]) {
                    stop(session);
                    return NULL;
                }
            }
            session->info = info;
            @synchronized (session) { session->active = YES; }
            return (__bridge_retained void *)session;
        } @catch (NSException *e) {
            stop(session);
            return NULL;
        }
    }
}

void reader_media_rate(void *ptr, float rate) {
    @autoreleasepool {
        @try {
            MPNowPlayingInfoCenter *info = ((__bridge MaxReaderMedia *)ptr)->info;
            info.nowPlayingInfo = @{MPMediaItemPropertyTitle: @"Max Reader",
                                    MPNowPlayingInfoPropertyPlaybackRate: @(rate)};
            info.playbackState = rate ? MPNowPlayingPlaybackStatePlaying : MPNowPlayingPlaybackStatePaused;
        } @catch (NSException *e) {}
    }
}

uint8_t reader_media_poll(void *ptr) {
    MaxReaderMedia *session = (__bridge MaxReaderMedia *)ptr;
    @synchronized (session) {
        if (!session->count) return 0;
        uint8_t event = session->events[0];
        memmove(session->events, session->events + 1, --session->count);
        return event;
    }
}

void reader_media_close(void *ptr) {
    @autoreleasepool { stop(CFBridgingRelease(ptr)); }
}
