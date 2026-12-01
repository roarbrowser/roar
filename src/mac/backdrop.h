// Window previews while Roar is behind another app (Controller::PaintPreview): a screenshot of each
// shown tab sits in its shell window under the tab window, for previews that capture the shell alone.
// Header-only so tests/backdrop_test.mm runs this exact code. Objective-C++ without ARC, like platform.mm.
#pragma once

#import <Cocoa/Cocoa.h>

#include <string>

namespace roar::platform::backdrop {

inline NSString* const kId = @"roar.backdrop";

// Shows |jpeg| in |parent| under the area |child| covers. Nothing while |active| (Roar in front).
inline void Add(NSWindow* parent, NSWindow* child, const std::string& jpeg, bool active) {
  // Autoreleased: a bare alloc leaked the decoded image of every preview, a window-sized IOSurface
  // (1.6 GB after a day of app switching, 1.43.7).
  NSImage* image = [[[NSImage alloc] initWithData:[NSData dataWithBytes:jpeg.data() length:jpeg.size()]] autorelease];
  if (!parent || !child || !image || active) return;
  NSView* content = parent.contentView;
  NSRect frame = [content convertRect:[parent convertRectFromScreen:child.frame] fromView:nil];
  NSImageView* view = [NSImageView imageViewWithImage:image];
  view.identifier = kId;
  view.imageScaling = NSImageScaleAxesIndependently;
  view.frame = frame;
  view.wantsLayer = YES;
  view.layer.cornerRadius = child.contentView.layer.cornerRadius;
  view.layer.masksToBounds = YES;
  [content addSubview:view positioned:NSWindowAbove relativeTo:nil];
}

// Removes every backdrop from |parent|.
inline void Clear(NSWindow* parent) {
  // The copy is autoreleased: an unreleased one kept every removed backdrop view (and its image) alive.
  for (NSView* v in [[parent.contentView.subviews copy] autorelease])
    if ([v.identifier isEqualToString:kId]) [v removeFromSuperview];
}

}  // namespace roar::platform::backdrop
