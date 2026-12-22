#import <PDFKit/PDFKit.h>

static PDFOutline *add(PDFOutline *parent, NSString *label, PDFPage *page) {
    PDFOutline *item = [PDFOutline new];
    item.label = label;
    if (page) item.destination = [[PDFDestination alloc] initWithPage:page atPoint:CGPointZero];
    [parent insertChild:item atIndex:parent.numberOfChildren];
    return item;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        PDFDocument *doc = [PDFDocument new];
        PDFPage *first = [PDFPage new], *last = [PDFPage new];
        [doc insertPage:first atIndex:0];
        [doc insertPage:last atIndex:1];
        if (![doc writeToFile:@(argv[1])]) return 1;
        PDFOutline *root = [PDFOutline new];
        PDFOutline *part = add(root, @"  Part\n  II  ", last);
        add(part, @"Résumé", first);
        add(root, @"  ", first);
        PDFOutline *link = add(root, @"External", nil);
        link.action = [[PDFActionURL alloc] initWithURL:[NSURL URLWithString:@"https://example.org"]];
        PDFOutline *end = add(root, @"End", nil);
        end.action = [[PDFActionGoTo alloc] initWithDestination:
            [[PDFDestination alloc] initWithPage:last atPoint:CGPointZero]];
        doc.outlineRoot = root;
        return [doc writeToFile:@(argv[2])] ? 0 : 1;
    }
}
