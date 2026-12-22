#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>

static void draw(CGContextRef ctx, NSString *text) {
    CTFontRef font = CTFontCreateWithName(CFSTR("Helvetica"), 40, NULL);
    NSAttributedString *str = [[NSAttributedString alloc] initWithString:text
        attributes:@{(__bridge NSString *)kCTFontAttributeName: (__bridge id)font}];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)str);
    CGContextSetTextPosition(ctx, 50, 130);
    CTLineDraw(line, ctx);
    CFRelease(line);
    CFRelease(font);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:@(argv[1])];
        CGRect rect = CGRectMake(0, 0, 600, 300);
        NSDictionary *info = @{(__bridge NSString *)kCGPDFContextTitle: @"Mixed book"};
        CGContextRef pdf = CGPDFContextCreateWithURL((__bridge CFURLRef)url, &rect, (__bridge CFDictionaryRef)info);
        CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
        CGContextRef bitmap = CGBitmapContextCreate(NULL, 600, 300, 8, 0, rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
        CGContextSetRGBFillColor(bitmap, 1, 1, 1, 1);
        CGContextFillRect(bitmap, rect);
        draw(bitmap, @"Welcome to the library");
        CGImageRef scan = CGBitmapContextCreateImage(bitmap);
        for (int i = 0; i < 2000; i++) {
            @autoreleasepool {
                CGPDFContextBeginPage(pdf, NULL);
                if (i == 1 || i == 2) CGContextDrawImage(pdf, rect, scan);
                else draw(pdf, [NSString stringWithFormat:@"Chapter %d", i + 1]);
                CGPDFContextEndPage(pdf);
            }
        }
        CGPDFContextClose(pdf);
        CGContextRelease(pdf);
        CGImageRelease(scan);
        CGContextRelease(bitmap);
        CGColorSpaceRelease(rgb);
    }
}
