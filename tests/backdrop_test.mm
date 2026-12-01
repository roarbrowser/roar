// Window preview backdrops (src/mac/backdrop.h) must not leak: each app switch adds one per shown tab
// and the next clears them. Before 1.43.8 every cycle kept its decoded image, a window-sized IOSurface.
// Counts this process's IOSurface regions over many add/clear cycles in a window that is on screen but
// invisible (alpha 0, behind everything, click-through), so nothing takes focus.
#import <Cocoa/Cocoa.h>

#include <cstdio>
#include <string>

#include "mac/backdrop.h"

namespace bd = roar::platform::backdrop;

static int Surfaces() {
  NSTask* t = [[[NSTask alloc] init] autorelease];
  t.executableURL = [NSURL fileURLWithPath:@"/bin/sh"];
  t.arguments = @[ @"-c", [NSString stringWithFormat:@"vmmap -noCoalesce %d 2>/dev/null | grep -c '^IOSurface'", getpid()] ];
  NSPipe* pipe = [NSPipe pipe];
  t.standardOutput = pipe;
  [t launchAndReturnError:nil];
  NSData* d = [pipe.fileHandleForReading readDataToEndOfFile];
  [t waitUntilExit];
  return [[[[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] autorelease] intValue];
}

static void Spin(double s) { [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:s]]; }

static int failures = 0;
static void Check(bool ok, const char* what) {
  printf("%s %s\n", ok ? "ok  " : "FAIL", what);
  if (!ok) ++failures;
}

int main(int argc, char** argv) {
  @autoreleasepool {
    if (argc < 2) return fprintf(stderr, "usage: backdrop_test <jpeg>\n"), 2;
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    NSData* jd = [NSData dataWithContentsOfFile:@(argv[1])];
    std::string jpeg((const char*)jd.bytes, jd.length);
    NSRect r = NSMakeRect(0, 0, 1600, 1000);
    auto make = [&] {
      NSWindow* w = [[NSWindow alloc] initWithContentRect:r styleMask:NSWindowStyleMaskBorderless
                                                  backing:NSBackingStoreBuffered defer:NO];
      w.releasedWhenClosed = NO;
      w.alphaValue = 0;
      w.ignoresMouseEvents = YES;
      w.contentView.wantsLayer = YES;
      [w orderBack:nil];
      return w;
    };
    NSWindow* shell = make();
    NSWindow* tab = make();
    Spin(0.5);
    auto cycle = [&] {
      @autoreleasepool { bd::Add(shell, tab, jpeg, false); }
      Spin(0.25);
      @autoreleasepool { bd::Clear(shell); }
      Spin(0.25);
    };

    @autoreleasepool { bd::Add(shell, tab, jpeg, true); }
    Check(shell.contentView.subviews.count == 0, "no backdrop while Roar is in front");
    @autoreleasepool { bd::Add(shell, tab, jpeg, false); }
    Check(shell.contentView.subviews.count == 1, "a backdrop while Roar is behind");
    @autoreleasepool { bd::Clear(shell); }
    Check(shell.contentView.subviews.count == 0, "clear removes it");

    int before = Surfaces();
    @autoreleasepool { bd::Add(shell, tab, jpeg, false); }
    Spin(0.5);
    int shown = Surfaces();
    @autoreleasepool { bd::Clear(shell); }
    if (shown <= before) {
      printf("SKIP leak check: no IOSurface appeared for a backdrop (no window server drawing here)\n");
    } else {
      for (int i = 0; i < 5; ++i) cycle();
      Spin(1);
      int warm = Surfaces();
      for (int i = 0; i < 25; ++i) cycle();
      Spin(1);
      int after = Surfaces();
      printf("IOSurfaces: %d at start, %d after 5 cycles, %d after 30\n", before, warm, after);
      // The leak added at least one per cycle (25 more here); Core Animation's own pool stays flat.
      Check(after - warm < 5, "backdrops don't pile up over 25 more app switches");
    }
    [shell orderOut:nil];
    [tab orderOut:nil];
  }
  return failures ? 1 : 0;
}
