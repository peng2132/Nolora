#import "../../src-tauri/src/native_input.m"

@interface TestPage : NSObject
@property(nonatomic) NSDictionary *action;
@end

@implementation TestPage
- (void)evaluateJavaScript:(NSString *)source completionHandler:(void (^)(id, NSError *))handler {
    NSString *prefix = @"window.__noloraNativeInput?.(";
    if (![source hasPrefix:prefix] || ![source hasSuffix:@")"]) abort();
    NSRange argument = NSMakeRange(prefix.length, source.length - prefix.length - 1);
    NSData *json = [[source substringWithRange:argument] dataUsingEncoding:NSUTF8StringEncoding];
    _action = [NSJSONSerialization JSONObjectWithData:json options:0 error:NULL];
}
@end

@implementation NoloraInput (PropertyFixtures)
- (void)testBegin:(TestPage *)page text:(NSString *)text selection:(NSRange)selection offset:(NSUInteger)offset {
    _webView = (WKWebView *)(id)page;
    _editor = 5;
    _revision = 7;
    _serial = 0;
    _offset = offset;
    _text = [text mutableCopy];
    _selection = selection;
    _marked = NoRange;
    _originalText = nil;
    _active = YES;
}

- (BOOL)testAcknowledge:(NSTimeInterval)handled origin:(NSTimeInterval)origin
        width:(NSTimeInterval)width expectedKey:(NSTimeInterval)key previousKey:(NSTimeInterval)previous ready:(BOOL)ready {
    _clockReady = ready;
    _webOriginLow = origin;
    _webOriginHigh = origin + width;
    _webKeyTime = key;
    _previousWebKeyTime = previous;
    _webInputReady = NO;
    _needsWebProof = YES;
    BOOL accepted = [self acknowledgeWebKey:handled];
    if (_webInputReady != accepted || _needsWebProof == accepted || (!accepted && _webKeyTime != key)
        || (accepted && _webKeyTime != 0)) abort();
    return accepted;
}
@end

static void Require(BOOL result, const char *property, NSUInteger sample) {
    if (result) return;
    fprintf(stderr, "%s failed at sample %lu\n", property, sample);
    exit(1);
}

static void CheckComposition(void) {
    NSArray<NSString *> *tokens = @[@"a", @"中文", @"📝", @"e\u0301", @"한글", @"\t", @"カナ"];
    TestPage *page = [TestPage new];
    NoloraInput *input = [NoloraInput new];
    NSUInteger sample = 0;
    for (NSString *prefix in tokens) {
        for (NSString *selected in tokens) {
            for (NSString *suffix in tokens) {
                sample++;
                @autoreleasepool {
                    NSString *source = [NSString stringWithFormat:@"%@%@%@", prefix, selected, suffix];
                    NSRange selection = NSMakeRange(prefix.length, sample % 3 == 0 ? 0 : selected.length);
                    NSUInteger offset = sample * 13;
                    [input testBegin:page text:source selection:selection offset:offset];
                    NSRange actual;
                    NSRange query = NSMakeRange(selection.location, NSUIntegerMax);
                    NSString *rest = [source substringFromIndex:selection.location];
                    Require([[[input attributedSubstringForProposedRange:query actualRange:&actual] string] isEqual:rest]
                        && NSEqualRanges(actual, NSMakeRange(query.location, rest.length)), "N01 bounded text query", sample);
                    Require(![input attributedSubstringForProposedRange:NSMakeRange(source.length, 1) actualRange:&actual]
                        && NSEqualRanges(actual, NoRange), "N01 outside text query", sample);

                    NSString *marked = sample % 2 == 0 ? @"ni" : @"pin";
                    [input setMarkedText:marked selectedRange:NSMakeRange(marked.length + 5, 1) replacementRange:NoRange];
                    Require(input.hasMarkedText && NSEqualRanges(input.markedRange, NSMakeRange(selection.location, marked.length))
                        && [page.action[@"kind"] isEqual:@"mark"]
                        && [page.action[@"from"] isEqual:@(offset + selection.location)]
                        && [page.action[@"to"] isEqual:@(offset + NSMaxRange(selection))], "N02 initial mark", sample);
                    Require([page.action[@"selection"] isEqual:@[@(offset + selection.location + marked.length),
                        @(offset + selection.location + marked.length)]], "N02 selection clamping", sample);

                    if (sample % 5 == 0) {
                        [input setMarkedText:@"" selectedRange:NSMakeRange(0, 0) replacementRange:NoRange];
                        Require(!input.hasMarkedText && NSEqualRanges(input.selectedRange, selection)
                            && [page.action[@"kind"] isEqual:@"cancel"], "N02 cancelled composition", sample);
                        Require([[[input attributedSubstringForProposedRange:NSMakeRange(0, source.length) actualRange:NULL] string]
                            isEqual:source], "N02 cancelled text is restored", sample);
                        continue;
                    }

                    NSString *word = sample % 2 == 0 ? @"你好📝" : @"拼音";
                    if (sample % 2 == 0) {
                        [input setMarkedText:word selectedRange:NSMakeRange(word.length, 0) replacementRange:NoRange];
                        [input unmarkText];
                    } else {
                        [input insertText:[[NSAttributedString alloc] initWithString:word] replacementRange:NoRange];
                    }
                    Require(!input.hasMarkedText && [page.action[@"kind"] isEqual:@"insert"]
                        && [page.action[@"text"] isEqual:word]
                        && [page.action[@"from"] isEqual:@(offset + selection.location)]
                        && [page.action[@"to"] isEqual:@(offset + NSMaxRange(selection))], "N02 one committed edit", sample);
                    NSString *expected = [source stringByReplacingCharactersInRange:selection withString:word];
                    NSDictionary *commit = page.action;
                    [input insertText:@"ignored" replacementRange:NSMakeRange(expected.length + 1, 1)];
                    Require(page.action == commit && [[[input attributedSubstringForProposedRange:NSMakeRange(0, expected.length)
                        actualRange:NULL] string] isEqual:expected], "N02 invalid replacement leaves text untouched", sample);
                }
            }
        }
    }
    printf("N01 and N02: %lu generated text and composition cases\n", sample);
}

static void CheckKeyAcknowledgement(void) {
    NoloraInput *input = [NoloraInput new];
    NSUInteger cases = 0;
    for (NSUInteger i = 1; i <= 64; i++) {
        NSTimeInterval origin = 2000.0 * i;
        NSTimeInterval handled = 60.0 + 7.0 * i;
        NSTimeInterval width = (i % 8) * 0.25;
        NSTimeInterval low = origin + handled - 1.0;
        NSTimeInterval high = origin + handled + width + 1.0;
        for (NSNumber *valid in @[@(low), @((low + high) / 2), @(high)]) {
            Require([input testAcknowledge:handled origin:origin width:width expectedKey:valid.doubleValue previousKey:low - 2 ready:YES],
                "N03 a unique current key is confirmed", ++cases);
            Require(![input testAcknowledge:handled origin:origin width:width expectedKey:valid.doubleValue previousKey:low ready:YES],
                "N03 a reply that could belong to an older key is ignored", ++cases);
            Require(![input testAcknowledge:handled origin:origin width:width expectedKey:valid.doubleValue previousKey:low - 2 ready:NO],
                "N03 a reply before clock recovery is ignored", ++cases);
        }
        for (NSNumber *invalid in @[@(low - 0.125), @(high + 0.125), @0]) {
            Require(![input testAcknowledge:handled origin:origin width:width expectedKey:invalid.doubleValue previousKey:low - 2 ready:YES],
                "N03 late, early and absent keys are ignored", ++cases);
        }
        for (NSNumber *invalid in @[@(NAN), @(INFINITY), @(-1)]) {
            Require(![input testAcknowledge:invalid.doubleValue origin:origin width:width expectedKey:low previousKey:low - 2 ready:YES],
                "N03 invalid timestamps are ignored", ++cases);
        }
    }
    printf("N03: %lu generated acknowledgement cases\n", cases);
}

void CheckIcon(const char *path);

int main(int argc, const char *argv[]) {
    if (argc != 2) return 2;
    @autoreleasepool {
        CheckComposition();
        CheckKeyAcknowledgement();
        CheckIcon(argv[1]);
    }
    return 0;
}
