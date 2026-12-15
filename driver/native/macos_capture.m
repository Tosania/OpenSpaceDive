#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

typedef void (*osd_frame_cb)(
    void *ctx,
    const uint8_t *pixels,
    uint32_t width,
    uint32_t height,
    size_t stride,
    uint64_t ts_us
);

static id g_app_nap_token = nil;

void osd_macos_disable_app_nap(void) {
    if (g_app_nap_token != nil) return;
    NSActivityOptions opts = NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical;
    g_app_nap_token = [[NSProcessInfo processInfo] beginActivityWithOptions:opts
                                                                     reason:@"OpenSpaceDive low-latency input & capture"];
}

bool osd_macos_has_screen_permission(void) {
    return CGPreflightScreenCaptureAccess();
}

@interface OSDCaptureDelegate : NSObject <SCStreamOutput, SCStreamDelegate>
@property (nonatomic, assign) osd_frame_cb callback;
@property (nonatomic, assign) void *ctx;
@property (nonatomic, strong) SCStream *stream;
@property (nonatomic, strong) dispatch_queue_t queue;
@property (nonatomic, assign) uint64_t startNs;
@property (atomic, assign) BOOL stopped;
@end

@implementation OSDCaptureDelegate

- (void)stream:(SCStream *)stream
didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
        ofType:(SCStreamOutputType)type {
    (void)stream;
    if (self.stopped || type != SCStreamOutputTypeScreen) return;
    if (!CMSampleBufferIsValid(sampleBuffer)) return;

    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    if (attachments != NULL && CFArrayGetCount(attachments) > 0) {
        CFDictionaryRef dict = (CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
        if (dict != NULL) {
            CFNumberRef statusNum = (CFNumberRef)CFDictionaryGetValue(dict, SCStreamFrameInfoStatus);
            if (statusNum != NULL) {
                NSInteger status = 0;
                CFNumberGetValue(statusNum, kCFNumberNSIntegerType, &status);
                if (status != SCFrameStatusComplete) return;
            }
        }
    }

    CVPixelBufferRef pb = CMSampleBufferGetImageBuffer(sampleBuffer);
    if (pb == NULL) return;
    if (CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) return;

    const uint8_t *base = (const uint8_t *)CVPixelBufferGetBaseAddress(pb);
    size_t w = CVPixelBufferGetWidth(pb);
    size_t h = CVPixelBufferGetHeight(pb);
    size_t stride = CVPixelBufferGetBytesPerRow(pb);
    uint64_t nowNs = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    uint64_t tsUs = (nowNs >= self.startNs) ? ((nowNs - self.startNs) / 1000ULL) : 0ULL;

    if (base != NULL && w > 0 && h > 0 && self.callback != NULL) {
        self.callback(self.ctx, base, (uint32_t)w, (uint32_t)h, stride, tsUs);
    }
    CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    (void)stream;
    (void)error;
    self.stopped = YES;
}

@end

static BOOL pid_in_list(pid_t pid, const int32_t *list, size_t count) {
    for (size_t i = 0; i < count; i++) {
        if ((pid_t)list[i] == pid) return YES;
    }
    return NO;
}

static BOOL wid_in_list(CGWindowID wid, const uint32_t *list, size_t count) {
    for (size_t i = 0; i < count; i++) {
        if ((CGWindowID)list[i] == wid) return YES;
    }
    return NO;
}

void *osd_macos_capture_start(
    uint32_t fps,
    uint32_t max_edge,
    const int32_t *exclude_pids,
    size_t exclude_pid_count,
    const uint32_t *exclude_wids,
    size_t exclude_wid_count,
    osd_frame_cb cb,
    void *ctx
) {
    @autoreleasepool {
        if (!CGPreflightScreenCaptureAccess()) {
            return NULL;
        }
        if (fps == 0) fps = 15;
        if (fps > 60) fps = 60;
        if (max_edge == 0) max_edge = 1280;
        if (max_edge > 2560) max_edge = 2560;

        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block SCShareableContent *content = nil;
        __block NSError *contentErr = nil;

        [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                                   onScreenWindowsOnly:YES
                                                     completionHandler:^(SCShareableContent *sc, NSError *err) {
            content = sc;
            contentErr = err;
            dispatch_semaphore_signal(sem);
        }];

        if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) != 0) {
            return NULL;
        }
        if (contentErr != nil || content == nil || content.displays.count == 0) {
            return NULL;
        }

        CGDirectDisplayID mainId = CGMainDisplayID();
        SCDisplay *display = content.displays.firstObject;
        for (SCDisplay *d in content.displays) {
            if (d.displayID == mainId) {
                display = d;
                break;
            }
        }

        NSMutableArray<SCWindow *> *excluded = [NSMutableArray array];
        for (SCWindow *w in content.windows) {
            pid_t ownerPid = w.owningApplication ? w.owningApplication.processID : -1;
            if ((ownerPid > 0 && pid_in_list(ownerPid, exclude_pids, exclude_pid_count)) ||
                wid_in_list(w.windowID, exclude_wids, exclude_wid_count)) {
                [excluded addObject:w];
            }
        }

        SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:excluded];

        size_t dw = (size_t)display.width;
        size_t dh = (size_t)display.height;
        size_t outW = dw;
        size_t outH = dh;
        size_t longest = dw > dh ? dw : dh;
        if (longest > max_edge && longest > 0) {
            double scale = (double)max_edge / (double)longest;
            outW = (size_t)llround((double)dw * scale);
            outH = (size_t)llround((double)dh * scale);
        }
        outW = (outW < 2) ? 2 : (outW & ~(size_t)1);
        outH = (outH < 2) ? 2 : (outH & ~(size_t)1);

        SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
        cfg.width = outW;
        cfg.height = outH;
        cfg.pixelFormat = kCVPixelFormatType_32BGRA;
        cfg.minimumFrameInterval = CMTimeMake(1, (int32_t)fps);
        cfg.queueDepth = 3;
        cfg.showsCursor = YES;
        cfg.capturesAudio = NO;

        OSDCaptureDelegate *delegate = [[OSDCaptureDelegate alloc] init];
        delegate.callback = cb;
        delegate.ctx = ctx;
        delegate.queue = dispatch_queue_create("org.soarlab.openspacedive.capture", DISPATCH_QUEUE_SERIAL);
        delegate.startNs = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
        delegate.stopped = NO;

        SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:delegate];
        NSError *addErr = nil;
        if (![stream addStreamOutput:delegate
                                type:SCStreamOutputTypeScreen
                  sampleHandlerQueue:delegate.queue
                               error:&addErr] || addErr != nil) {
            return NULL;
        }
        delegate.stream = stream;

        dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
        __block NSError *startErr = nil;
        [stream startCaptureWithCompletionHandler:^(NSError *err) {
            startErr = err;
            dispatch_semaphore_signal(startSem);
        }];
        if (dispatch_semaphore_wait(startSem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) != 0 ||
            startErr != nil) {
            delegate.stopped = YES;
            return NULL;
        }

        return (void *)CFBridgingRetain(delegate);
    }
}

void osd_macos_capture_stop(void *handle) {
    if (handle == NULL) return;
    @autoreleasepool {
        OSDCaptureDelegate *delegate = (OSDCaptureDelegate *)CFBridgingRelease(handle);
        delegate.stopped = YES;
        delegate.callback = NULL;
        if (delegate.stream != nil) {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            [delegate.stream stopCaptureWithCompletionHandler:^(NSError *err) {
                (void)err;
                dispatch_semaphore_signal(sem);
            }];
            dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
            delegate.stream = nil;
        }
    }
}
