#import <PDFKit/PDFKit.h>

// All borrowed PDFKit objects stay on the document worker inside a pool.
void *reader_open(const char *path, size_t *count, char **title) {
    @autoreleasepool {
        @try {
            NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
            PDFDocument *doc = [[PDFDocument alloc] initWithURL:url];
            if (!doc || doc.isLocked || !doc.pageCount) return NULL;
            *count = doc.pageCount;
            NSString *name = doc.documentAttributes[PDFDocumentTitleAttribute];
            if ([name isKindOfClass:NSString.class] && name.UTF8String) *title = strdup(name.UTF8String);
            return (__bridge_retained void *)doc;
        } @catch (NSException *e) { return NULL; }
    }
}

void reader_close(void *ptr) {
    @autoreleasepool { (void)CFBridgingRelease(ptr); }
}

static NSString *page_fields(PDFPage *page, NSString *raw) {
    NSMutableString *text = [NSMutableString string];
    NSMutableSet<NSString *> *seen = nil;
    CGRect crop = [page boundsForBox:kPDFDisplayBoxCropBox];
    for (PDFAnnotation *field in page.annotations) {
        @try {
            if (![[field valueForAnnotationKey:PDFAnnotationKeySubtype] isEqual:PDFAnnotationSubtypeWidget] ||
                !field.shouldDisplay || CGRectIsEmpty(CGRectIntersection(crop, field.bounds))) continue;
            // Hidden and NoView suppress screen display even when Print is set.
            NSUInteger flags = [[field valueForAnnotationKey:PDFAnnotationKeyFlags] unsignedIntegerValue];
            if ((flags & (2 | 32)) || field.isPasswordField) continue;
            BOOL choice = [field.widgetFieldType isEqual:PDFAnnotationWidgetSubtypeChoice];
            if (!choice && ![field.widgetFieldType isEqual:PDFAnnotationWidgetSubtypeText]) continue;
            NSString *value = field.widgetStringValue;
            if (choice && value) {
                NSUInteger index = [field.values indexOfObject:value];
                if (field.values && index < field.choices.count) value = field.choices[index];
            }
            value = [value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            if (!value.length) continue;
            if (!seen) {
                seen = [NSMutableSet set];
                for (NSString *line in [raw componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
                    [seen addObject:[line stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet]];
                }
            }
            if ([seen containsObject:value]) continue;
            [seen addObject:value];
            if (text.length) [text appendString:@"\n"];
            [text appendString:value];
        } @catch (NSException *e) { continue; }
    }
    return text;
}

static BOOL append_line(NSMutableArray *lines, PDFPage *page, NSString *raw, NSRange range, CGRect crop) {
    PDFSelection *selection = [page selectionForRange:range];
    if (!selection) return NO;
    CGRect box = CGRectIntersection(crop, [selection boundsForPage:page]);
    if (CGRectIsEmpty(box)) return NO;
    double left = (CGRectGetMinX(box) - CGRectGetMinX(crop)) / crop.size.width;
    double right = (CGRectGetMaxX(box) - CGRectGetMinX(crop)) / crop.size.width;
    double y = (CGRectGetMaxY(crop) - CGRectGetMidY(box)) / crop.size.height;
    double height = box.size.height / crop.size.height;
    if (!(0 <= left && left < right && right <= 1 && 0 <= y && y <= 1 && 0 < height && height <= 1)) return NO;
    [lines addObject:@{@"text": [raw substringWithRange:range], @"left": @(left), @"right": @(right),
                       @"y": @(y), @"height": @(height)}];
    return YES;
}

static NSArray *page_lines(PDFPage *page, NSString *raw) {
    CGRect crop = [page boundsForBox:kPDFDisplayBoxCropBox];
    if (page.rotation || CGRectIsEmpty(crop) || page.numberOfCharacters != raw.length) return @[];
    NSMutableArray *lines = [NSMutableArray array];
    NSCharacterSet *space = NSCharacterSet.whitespaceCharacterSet;
    // Unlike selectionForRange:, characterBoundsAtIndex: skips line breaks.
    NSUInteger next = 0, breaks = 0;
    while (next < raw.length) {
        @autoreleasepool {
            NSUInteger start = next, end;
            [raw getLineStart:NULL end:&next contentsEnd:&end forRange:NSMakeRange(start, 0)];
            NSUInteger separators = next - end;
            while (start < end && [space characterIsMember:[raw characterAtIndex:start]]) start++;
            while (end > start && [space characterIsMember:[raw characterAtIndex:end - 1]]) end--;
            // PDFKit may join aligned columns with a single synthetic space.
            // Probe only the glyphs on either side of each whitespace run.
            for (NSUInteger pos = start; pos < end;) {
                NSRange gap = [raw rangeOfCharacterFromSet:space options:0 range:NSMakeRange(pos, end - pos)];
                if (gap.location == NSNotFound) break;
                pos = NSMaxRange(gap);
                while (pos < end && [space characterIsMember:[raw characterAtIndex:pos]]) pos++;
                CGRect a = [page characterBoundsAtIndex:gap.location - 1 - breaks];
                CGRect b = [page characterBoundsAtIndex:pos - breaks];
                if (CGRectIsEmpty(a) || CGRectIsEmpty(b)) continue;
                CGFloat distance = CGRectGetMinX(b) - CGRectGetMaxX(a);
                if (distance > MAX(crop.size.width * 0.025, 1.5 * MAX(a.size.height, b.size.height))) {
                    if (!append_line(lines, page, raw, NSMakeRange(start, gap.location - start), crop)) return @[];
                    start = pos;
                }
            }
            if (start < end && !append_line(lines, page, raw, NSMakeRange(start, end - start), crop)) return @[];
            breaks += separators;
        }
    }
    return lines;
}

char *reader_text(void *ptr, size_t index) {
    @autoreleasepool {
        @try {
            PDFPage *page = [(__bridge PDFDocument *)ptr pageAtIndex:index];
            if (!page) return NULL;
            NSString *raw = page.string ?: @"";
            NSArray *lines;
            @try { lines = page_lines(page, raw); }
            @catch (NSException *e) { lines = @[]; }
            NSDictionary *result = @{@"text": raw, @"fields": page_fields(page, raw), @"lines": lines};
            NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:NULL];
            NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            return json ? strdup(json.UTF8String) : NULL;
        } @catch (NSException *e) { return NULL; }
    }
}

// Caller provides space for limit * limit RGBA pixels. Render the rotated crop box.
bool reader_pixels(void *ptr, size_t index, uint8_t *pixels, size_t limit, uint32_t *w, uint32_t *h) {
    @autoreleasepool {
        CGContextRef ctx = NULL;
        @try {
            PDFPage *page = [(__bridge PDFDocument *)ptr pageAtIndex:index];
            CGPDFPageRef ref = page.pageRef;
            if (!ref) return false;
            CGSize size = CGPDFPageGetBoxRect(ref, kCGPDFCropBox).size;
            if (!isfinite(size.width) || !isfinite(size.height) || size.width <= 0 || size.height <= 0) return false;
            double scale = MIN(3., limit / MAX(size.width, size.height));
            *w = MIN(limit, ceil(size.width * scale));
            *h = MIN(limit, ceil(size.height * scale));
            if (CGPDFPageGetRotationAngle(ref) % 180) {
                uint32_t tmp = *w; *w = *h; *h = tmp;
            }
            CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
            ctx = CGBitmapContextCreate(pixels, *w, *h, 8, 4 * *w, rgb,
                kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
            CGColorSpaceRelease(rgb);
            if (!ctx) return false;
            CGRect rect = CGRectMake(0, 0, *w, *h);
            CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
            CGContextFillRect(ctx, rect);
            CGContextConcatCTM(ctx, CGPDFPageGetDrawingTransform(ref, kCGPDFCropBox, rect, 0, true));
            CGContextDrawPDFPage(ctx, ref);
            return true;
        } @catch (NSException *e) { return false; }
        @finally { if (ctx) CGContextRelease(ctx); }
    }
}

typedef void (*OutlineVisitor)(void *, size_t, const char *);

// Budget counts visited nodes, including unusable destinations and empty labels.
static void visit_children(PDFDocument *doc, PDFOutline *parent, unsigned depth,
                           size_t *remaining, OutlineVisitor visit, void *context) {
    if (!depth || !*remaining) return;
    NSUInteger count = parent.numberOfChildren;
    for (NSUInteger i = 0; i < count && *remaining; i++) {
        (*remaining)--;
        @autoreleasepool {
            @try {
                PDFOutline *item = [parent childAtIndex:i];
                // PDFKit also resolves local GoTo actions through destination.
                PDFPage *page = item.destination.page;
                NSString *label = item.label;
                if (page && label.length && label.length <= 4096) {
                    NSUInteger index = [doc indexForPage:page];
                    const char *text = label.UTF8String;
                    if (index < doc.pageCount && text) visit(context, index, text);
                }
                visit_children(doc, item, depth - 1, remaining, visit, context);
            } @catch (NSException *e) { continue; }
        }
    }
}

void reader_outline(void *ptr, OutlineVisitor visit, void *context) {
    @autoreleasepool {
        @try {
            PDFDocument *doc = (__bridge PDFDocument *)ptr;
            size_t remaining = 4096;
            visit_children(doc, doc.outlineRoot, 32, &remaining, visit, context);
        } @catch (NSException *e) { return; }
    }
}
