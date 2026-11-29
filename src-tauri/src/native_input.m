#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <WebKit/WebKit.h>
#import <math.h>

static NSString * const InputChannel = @"noloraInput";
static NSString * const PunctuationKeys = @",.?!:;\"'\\/()<>，。！？：；、";
static const NSRange NoRange = {NSNotFound, 0};
static const NSEventModifierFlags ShortcutModifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption;
static const NSTimeInterval WebClockPrecision = 1; // WebKit rounds DOM times to milliseconds.

static BOOL IsChineseInputMethod(void) {
    TISInputSourceRef source = TISCopyCurrentKeyboardInputSource();
    if (!source) return NO;
    CFTypeRef type = TISGetInputSourceProperty(source, kTISPropertyInputSourceType);
    BOOL result = NO;
    if (type && CFEqual(type, kTISTypeKeyboardInputMode)) {
        NSArray<NSString *> *languages = (__bridge NSArray *)TISGetInputSourceProperty(source, kTISPropertyInputSourceLanguages);
        for (NSString *language in languages) {
            if ([language isEqualToString:@"zh"] || [language hasPrefix:@"zh-"]) {
                result = YES;
                break;
            }
        }
    }
    CFRelease(source);
    return result;
}

static NSString *PlainText(id value) {
    if ([value isKindOfClass:NSAttributedString.class]) return [value string];
    return [value isKindOfClass:NSString.class] ? value : @"";
}

static NSTimeInterval Uptime(void) {
    return NSProcessInfo.processInfo.systemUptime * 1000;
}

@interface NoloraInput : NSObject <NSTextInputClient, WKScriptMessageHandler>
- (instancetype)initWithWebView:(WKWebView *)webView;
@end

@implementation NoloraInput {
    __weak WKWebView *_webView;
    NSTextInputContext *_context;
    id _monitor;
    NSUInteger _editor, _revision, _serial, _offset;
    NSUInteger _keyEditor, _keySequence, _pendingKey, _clockRecoveryAttempts;
    NSInteger _headingHashes;
    NSTimeInterval _webKeyTime, _previousWebKeyTime, _lastWebKeyTime, _focusInvalidatedAt;
    NSTimeInterval _webOriginLow, _webOriginHigh;
    BOOL _clockReady, _clockSyncing, _clockRecoveryScheduled, _needsWebProof;
    NSDictionary *_deferredKeyState;
    NSMutableIndexSet *_routedKeyUps;
    NSEvent *_waitingReturn, *_waitingReturnUp;
    NSMutableString *_text;
    NSRange _selection, _marked, _originalSelection, _edit;
    NSString *_originalText;
    NSUInteger _insertedLength;
    NSRect _caret;
    CGFloat _viewportWidth;
    BOOL _active, _contextReady, _sentAction, _passCommand, _literalKey, _webInputReady, _webComposing, _webChoosing;
    BOOL _webChoiceCommitted;
}

- (instancetype)initWithWebView:(WKWebView *)webView {
    if (!(self = [super init])) return nil;
    _webView = webView;
    _marked = NoRange;
    _context = [[NSTextInputContext alloc] initWithClient:self];
    _routedKeyUps = [NSMutableIndexSet indexSet];
    __weak NoloraInput *weakSelf = self;
    _monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskLeftMouseDown |
        NSEventMaskRightMouseDown | NSEventMaskOtherMouseDown handler:^NSEvent *(NSEvent *event) {
        NoloraInput *input = weakSelf;
        return input ? [input handleEvent:event] : event;
    }];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowResigned:)
        name:NSWindowDidResignKeyNotification object:nil];
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(workspaceWoke:)
        name:NSWorkspaceDidWakeNotification object:nil];
    return self;
}

- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
}

- (void)windowResigned:(NSNotification *)notification {
    if (notification.object != _webView.window) return;
    _focusInvalidatedAt = Uptime();
    [self clearKeyFocus];
    _webInputReady = NO;
    [_routedKeyUps removeAllIndexes];
    [self finishInput];
}

- (void)workspaceWoke:(NSNotification *)notification {
    _clockReady = NO;
    if (_webView.window.isKeyWindow) [self synchronizeWebClock];
}

- (void)clearKeyFocus {
    [self releaseReturn:NO];
    // Re-establish ownership with a new browser key if we left before the last reply.
    _needsWebProof = _needsWebProof || _webKeyTime || _webComposing;
    _webKeyTime = 0;
    _keyEditor = 0;
    _pendingKey = 0;
    _webComposing = NO;
    _webChoosing = NO;
    _webChoiceCommitted = NO;
    _deferredKeyState = nil;
}

- (void)finishInput {
    BOOL wasComposing = [self hasMarkedText];
    [self cancelMark];
    if (_active) {
        _active = NO;
        if (wasComposing) [_context discardMarkedText];
        [_context deactivate];
        // The first responder stayed in the page, so AppKit hasn't reactivated its input context.
        if (_webView.window.isKeyWindow) [_webView.inputContext activate];
    }
}

- (NSEvent *)handleEvent:(NSEvent *)event {
    WKWebView *view = _webView;
    if (event.window != view.window || !view.window.isKeyWindow) return event;
    if (event.type == NSEventTypeKeyUp) {
        if (_waitingReturn && event.keyCode == _waitingReturn.keyCode) {
            _waitingReturnUp = event;
            return nil;
        }
        if (![_routedKeyUps containsIndex:event.keyCode]) return event;
        [_routedKeyUps removeIndex:event.keyCode];
        return nil;
    }
    [self releaseReturn:NO]; // Preserve order if another physical key or click arrives first.
    if (!_editor && !_keyEditor && !_needsWebProof) return event;
    if (event.type != NSEventTypeKeyDown) {
        _focusInvalidatedAt = event.timestamp * 1000;
        [self clearKeyFocus];
        [self finishInput];
        _contextReady = NO;
        _editor = 0; // The renderer will publish the selection resolved by the click.
        return event;
    }
    id responder = view.window.firstResponder;
    if (![responder isKindOfClass:NSView.class] || ![(NSView *)responder isDescendantOf:view]) {
        _focusInvalidatedAt = Uptime();
        [self clearKeyFocus];
        [self finishInput];
        return event;
    }
    BOOL marked = [self hasMarkedText];
    BOOL returningFromChoice = _keyEditor && _webChoosing && event.keyCode == kVK_Return && !event.isARepeat
        && !(event.modifierFlags & (ShortcutModifiers | NSEventModifierFlagShift))
        && event.timestamp * 1000 - _webKeyTime < 100;
    if (returningFromChoice && _webChoiceCommitted && !_webComposing && !marked && [self sendEditingKey:event]) return nil;
    if (!(event.modifierFlags & ShortcutModifiers) && !_webComposing && !_webKeyTime && !_needsWebProof) {
        if (_keyEditor && !marked && [self sendEditingKey:event]) return nil;
        if (_webInputReady && _contextReady && _editor == _keyEditor && !_pendingKey) {
            NSString *key = event.charactersIgnoringModifiers;
            unichar letter = key.length == 1 ? [key characterAtIndex:0] : 0;
            BOOL startsWord = (letter >= 'a' && letter <= 'z') || (letter >= 'A' && letter <= 'Z');
            NSString *characters = event.characters;
            BOOL punctuation = _active && !marked && characters.length == 1 && [PunctuationKeys containsString:characters];
            if ((marked || startsWord || punctuation) && IsChineseInputMethod()) {
                if (!_active) {
                    _active = YES;
                    [_context activate];
                }
                _sentAction = NO;
                _passCommand = NO;
                _literalKey = punctuation;
                BOOL accepted = [_context handleEvent:event];
                _literalKey = NO;
                if (_sentAction || (accepted && !_passCommand)) return nil;
                // If WebKit gets the starting key, let it own the whole composition.
                [self finishInput];
                _contextReady = NO;
                _editor = 0;
            }
        }
    }
    [self finishInput];
    [_routedKeyUps removeIndex:event.keyCode];
    if (returningFromChoice && IsChineseInputMethod()) {
        // A Return just behind candidate selection can reuse that key's result.
        _waitingReturn = event;
        __weak NoloraInput *weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 32 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            NoloraInput *input = weakSelf;
            if (input && input->_waitingReturn == event) [input releaseReturn:NO];
        });
        return nil;
    }
    if (_keyEditor || _needsWebProof) [self noteWebKey:event];
    return event;
}

- (void)noteWebKey:(NSEvent *)event {
    // The next key can arrive before WebKit has delivered compositionstart to the page.
    _previousWebKeyTime = _lastWebKeyTime;
    _webKeyTime = _lastWebKeyTime = event.timestamp * 1000;
    _clockRecoveryAttempts = 0;
    _webChoosing = NO;
    _webChoiceCommitted = NO;
    if (_webComposing && !(event.modifierFlags & (ShortcutModifiers | NSEventModifierFlagShift))) {
        NSString *key = event.characters;
        unichar value = key.length == 1 ? [key characterAtIndex:0] : 0;
        _webChoosing = value == ' ' || (value >= '1' && value <= '9');
    }
    if (!_webComposing || _webChoosing) [self scheduleWebClockRecovery];
}

- (void)releaseReturn:(BOOL)committed {
    NSEvent *down = _waitingReturn, *up = _waitingReturnUp;
    if (!down) return;
    _waitingReturn = _waitingReturnUp = nil;
    NSWindow *window = _webView.window;
    if (!window.isKeyWindow) return;
    if (committed && [self sendEditingKey:down]) {
        if (up) [_routedKeyUps removeIndex:down.keyCode];
    } else {
        // Resume the original events at the window, past this local event monitor.
        [self noteWebKey:down];
        [window sendEvent:down];
        if (up) [window sendEvent:up];
    }
}

- (BOOL)sendEditingKey:(NSEvent *)event {
    BOOL shift = (event.modifierFlags & NSEventModifierFlagShift) != 0;
    NSString *action = nil;
    if (!shift && _active && _contextReady && _editor == _keyEditor) {
        switch (event.keyCode) {
            case kVK_Delete: action = @"Backspace"; break;
            case kVK_ForwardDelete: action = @"Delete"; break;
            case kVK_LeftArrow: action = @"ArrowLeft"; break;
            case kVK_RightArrow: action = @"ArrowRight"; break;
            case kVK_UpArrow: action = @"ArrowUp"; break;
            case kVK_DownArrow: action = @"ArrowDown"; break;
            default: break;
        }
    }
    if (!action) {
        if (_headingHashes < 0 && event.keyCode != kVK_Return) return NO;
        NSString *key = event.characters;
        if (!shift && [key isEqualToString:@"\r"]) action = @"Enter";
        else if (!shift && [key isEqualToString:@" "] && _headingHashes > 0) action = @" ";
        else if ([key isEqualToString:@"#"] && _headingHashes >= 0 && _headingHashes < 6) action = @"#";
    }
    if (!action || !IsChineseInputMethod()) return NO;
    // Keep the AppKit context active and wait for fresh text before it can handle the next word.
    _pendingKey = ++_keySequence;
    _headingHashes = [action isEqualToString:@"#"] ? _headingHashes + 1 : -1;
    [_routedKeyUps addIndex:event.keyCode];
    [_webView evaluateJavaScript:[NSString stringWithFormat:
        @"window.__noloraNativeInput?.({kind:'key',id:%lu,keyVersion:%lu,key:'%@'})",
        _keyEditor, _pendingKey, action] completionHandler:nil];
    return YES;
}

- (BOOL)acknowledgeWebKey:(NSTimeInterval)handled {
    if (!_clockReady || !_webKeyTime || !(handled > 0) || !isfinite(handled)) return NO;
    NSTimeInterval low = handled + _webOriginLow - WebClockPrecision;
    NSTimeInterval high = handled + _webOriginHigh + WebClockPrecision;
    // Reject a reply that could also belong to an earlier forwarded key.
    if (_webKeyTime < low || _webKeyTime > high || _previousWebKeyTime >= low) return NO;
    _webInputReady = YES;
    _needsWebProof = NO;
    _webKeyTime = 0;
    _webChoosing = NO;
    _webChoiceCommitted = NO;
    return YES;
}

- (void)receiveKeyState:(NSDictionary *)body {
    NSUInteger editor = [body[@"id"] unsignedIntegerValue];
    NSTimeInterval handled = [body[@"handled"] doubleValue];
    BOOL focus = [body[@"kind"] isEqualToString:@"focusKeys"];
    if (focus || (!_keyEditor && handled > 0)) {
        if (!_webView.window.isKeyWindow) return;
        if (_focusInvalidatedAt && !_clockReady) {
            _deferredKeyState = body;
            [self synchronizeWebClock];
            return;
        }
        NSTimeInterval time = focus ? [body[@"time"] doubleValue] : handled;
        if (_focusInvalidatedAt && time + _webOriginLow - WebClockPrecision < _focusInvalidatedAt) return;
        if (_keyEditor && _keyEditor != editor) {
            _webInputReady = NO;
            [self clearKeyFocus];
        }
        _keyEditor = editor;
    }
    if (!editor || editor != _keyEditor) return;
    if (!_clockReady) [self synchronizeWebClock];
    BOOL matched = [self acknowledgeWebKey:handled];
    if (!handled || matched) {
        _webComposing = [body[@"composing"] boolValue];
        if ([body[@"keyVersion"] unsignedIntegerValue] >= _pendingKey) _headingHashes = [body[@"hashes"] integerValue];
    }
    if (matched) [self releaseReturn:!_webComposing];
    else if (_webKeyTime && !_webComposing) {
        NSNumber *value = body[@"committed"];
        if (_clockReady && _webInputReady && !_needsWebProof && _webChoosing && [value isKindOfClass:NSNumber.class]) {
            NSTimeInterval committed = value.doubleValue;
            // Accept only a composition ending after this choice. Keep waiting for the original key acknowledgment.
            if (isfinite(committed) && committed > 0
                && committed + _webOriginLow - WebClockPrecision >= _webKeyTime
                && committed + _webOriginHigh + WebClockPrecision - _webKeyTime < 100) {
                _webChoiceCommitted = YES;
                [self releaseReturn:YES];
            }
        }
        [self scheduleWebClockRecovery];
    }
}

- (void)scheduleWebClockRecovery {
    if (_clockRecoveryScheduled || _clockRecoveryAttempts >= 5) return;
    _clockRecoveryScheduled = YES;
    NSUInteger delay = 80U << MIN(_clockRecoveryAttempts, 3U);
    __weak NoloraInput *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delay * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        NoloraInput *input = weakSelf;
        if (!input) return;
        input->_clockRecoveryScheduled = NO;
        if (input->_webKeyTime && !input->_webComposing && input->_webView.window.isKeyWindow) {
            input->_clockRecoveryAttempts++;
            [input synchronizeWebClock];
            [input scheduleWebClockRecovery];
        }
    });
}

- (void)synchronizeWebClock {
    if (_clockSyncing || !_webView.window.isKeyWindow) return;
    _clockSyncing = YES;
    NSTimeInterval started = Uptime();
    __weak NoloraInput *weakSelf = self;
    [_webView evaluateJavaScript:@"window.__noloraReadInput?.()" completionHandler:^(id result, NSError *error) {
        NoloraInput *input = weakSelf;
        if (!input) return;
        input->_clockSyncing = NO;
        NSTimeInterval ended = Uptime();
        if (error || ![result isKindOfClass:NSDictionary.class] || ended - started > 24) return;
        NSDictionary *state = result;
        NSNumber *time = state[@"time"];
        if (![time isKindOfClass:NSNumber.class] || !isfinite(time.doubleValue)) return;
        // The page sampled its monotonic clock between these two native samples.
        NSTimeInterval low = started - time.doubleValue - WebClockPrecision;
        NSTimeInterval high = ended - time.doubleValue + WebClockPrecision;
        if (input->_clockReady && MAX(low, input->_webOriginLow) <= MIN(high, input->_webOriginHigh)) {
            low = MAX(low, input->_webOriginLow);
            high = MIN(high, input->_webOriginHigh);
        }
        input->_webOriginLow = low;
        input->_webOriginHigh = high;
        input->_clockReady = YES;
        NSDictionary *pendingFocus = input->_deferredKeyState;
        input->_deferredKeyState = nil;
        if (pendingFocus) [input receiveKeyState:pendingFocus];
        // A missed IPC reply can be read back, but a timeout alone proves nothing about the IME.
        NSUInteger editor = [state[@"id"] unsignedIntegerValue];
        if (editor && editor == input->_keyEditor && [input acknowledgeWebKey:[state[@"handled"] doubleValue]]) {
            input->_webComposing = [state[@"composing"] boolValue];
            if ([state[@"keyVersion"] unsignedIntegerValue] >= input->_pendingKey) {
                input->_headingHashes = [state[@"hashes"] integerValue];
            }
            [input releaseReturn:!input->_webComposing];
        }
    }];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (!message.frameInfo.isMainFrame || message.webView != _webView
        || ![message.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *body = message.body;
    NSUInteger editor = [body[@"id"] unsignedIntegerValue];
    NSString *kind = body[@"kind"];
    if ([kind isEqualToString:@"blurKeys"]) {
        if (!_keyEditor || editor == _keyEditor) {
            _webInputReady = NO;
            [self clearKeyFocus];
        }
        return;
    }
    if ([kind isEqualToString:@"focusKeys"] || [kind isEqualToString:@"keys"]) {
        [self receiveKeyState:body];
        return;
    }
    if ([kind isEqualToString:@"clear"]) {
        if (editor == _editor) {
            [self finishInput];
            _contextReady = NO;
            _editor = 0;
        }
        return;
    }
    NSUInteger revision = [body[@"revision"] unsignedIntegerValue];
    if ([kind isEqualToString:@"invalidate"]) {
        if (editor == _editor && revision > _revision) {
            // A new caret or edit needs fresh text, but can reuse the idle input context.
            if ([self hasMarkedText]) [self finishInput];
            _revision = revision;
            _contextReady = NO;
        }
        return;
    }
    NSArray<NSNumber *> *rect = body[@"rect"];
    if (!editor || rect.count != 4 || rect[2].doubleValue <= 0 || rect[3].doubleValue <= 0) return;
    if (editor == _editor && revision < _revision) return;
    NSUInteger serial = [body[@"serial"] unsignedIntegerValue];
    NSUInteger keyVersion = [body[@"keyVersion"] unsignedIntegerValue];
    BOOL same = editor == _editor && revision == _revision;
    if ([kind isEqualToString:@"context"] && (!same || !_contextReady || (serial >= _serial && ![self hasMarkedText]))) {
        if (editor == _keyEditor && keyVersion < _pendingKey) return;
        NSUInteger offset = [body[@"from"] unsignedIntegerValue];
        NSString *text = PlainText(body[@"text"]);
        NSArray<NSNumber *> *selection = body[@"selection"];
        if (selection.count != 2 || selection[0].unsignedIntegerValue < offset
            || selection[1].unsignedIntegerValue < selection[0].unsignedIntegerValue
            || selection[1].unsignedIntegerValue - offset > text.length) return;
        if (editor != _editor || (!same && [self hasMarkedText])) [self finishInput];
        _editor = editor;
        _revision = revision;
        _serial = serial;
        _offset = offset;
        _text = [text mutableCopy];
        _selection = NSMakeRange(selection[0].unsignedIntegerValue - offset,
            selection[1].unsignedIntegerValue - selection[0].unsignedIntegerValue);
        _contextReady = YES;
        if (editor == _keyEditor) _pendingKey = 0;
        if (_webInputReady && !_active && editor == _keyEditor && !_webComposing && !_webKeyTime && !_needsWebProof
            && _webView.window.isKeyWindow && IsChineseInputMethod()) {
            _active = YES;
            [_context activate];
        }
    } else if (!same || !_contextReady) return;

    NSRect caret = NSMakeRect(rect[0].doubleValue, rect[1].doubleValue, 1, rect[2].doubleValue);
    if (!NSEqualRects(caret, _caret) || rect[3].doubleValue != _viewportWidth) {
        _caret = caret;
        _viewportWidth = rect[3].doubleValue;
        if (_active) [_context invalidateCharacterCoordinates];
    }
}

- (void)sendAction:(NSString *)kind range:(NSRange)range text:(NSString *)text {
    if (!_editor) return;
    _sentAction = YES;
    NSDictionary *payload = @{
        @"id": @(_editor), @"revision": @(_revision), @"serial": @(++_serial), @"kind": kind,
        @"from": @(range.location + _offset), @"to": @(NSMaxRange(range) + _offset), @"text": text,
        @"selection": @[@(_selection.location + _offset), @(NSMaxRange(_selection) + _offset)]
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:payload options:0 error:NULL];
    if (!json) return;
    NSString *argument = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    [_webView evaluateJavaScript:[NSString stringWithFormat:@"window.__noloraNativeInput?.(%@)", argument] completionHandler:nil];
}

- (void)cancelMark {
    if (!_originalText) return;
    _text = [_originalText mutableCopy];
    _originalText = nil;
    _marked = NoRange;
    _selection = _originalSelection;
    [self sendAction:@"cancel" range:NSMakeRange(0, 0) text:@""];
}

- (void)replaceRange:(NSRange)replacement withText:(NSString *)text selection:(NSRange)selection marked:(BOOL)mark {
    if (!_editor || !_active) return;
    NSRange range = replacement.location == NSNotFound ? ([self hasMarkedText] ? _marked : _selection) : replacement;
    if (range.location > _text.length || range.length > _text.length - range.location) return;
    if (mark && !text.length) {
        [self cancelMark];
        return;
    }
    NSRange edit = range;
    NSUInteger outputLength = text.length;
    if (_originalText) {
        NSRange changed = NSUnionRange(range, NSMakeRange(_edit.location, _insertedLength));
        edit = NSMakeRange(changed.location, changed.length - _insertedLength + _edit.length);
        outputLength += changed.length - range.length;
    } else if (mark) {
        _originalText = [_text copy];
        _originalSelection = _selection;
    }
    [_text replaceCharactersInRange:range withString:text];
    NSUInteger head = MIN(text.length, selection.location);
    _selection = NSMakeRange(range.location + head, MIN(text.length - head, selection.length));
    _marked = mark ? NSMakeRange(range.location, text.length) : NoRange;
    _edit = edit;
    _insertedLength = outputLength;
    if (!mark) _originalText = nil;
    NSString *kind = mark ? @"mark" : _literalKey ? @"type" : @"insert";
    [self sendAction:kind range:edit
        text:[_text substringWithRange:NSMakeRange(edit.location, outputLength)]];
}

- (void)insertText:(id)value replacementRange:(NSRange)range {
    NSString *text = PlainText(value);
    [self replaceRange:range withText:text selection:NSMakeRange(text.length, 0) marked:NO];
}

- (void)setMarkedText:(id)value selectedRange:(NSRange)selectedRange replacementRange:(NSRange)range {
    [self replaceRange:range withText:PlainText(value) selection:selectedRange marked:YES];
}

- (void)unmarkText {
    if (!_originalText) return;
    NSString *text = [_text substringWithRange:NSMakeRange(_edit.location, _insertedLength)];
    _originalText = nil;
    _marked = NoRange;
    [self sendAction:@"insert" range:_edit text:text];
}

- (void)doCommandBySelector:(SEL)command { _passCommand = YES; }
- (BOOL)hasMarkedText { return _marked.location != NSNotFound; }
- (NSRange)markedRange { return _marked; }
- (NSRange)selectedRange { return _selection; }
- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText { return @[]; }

- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actual {
    if (actual) *actual = NoRange;
    if (range.location >= _text.length || !range.length) return nil;
    range.length = MIN(range.length, _text.length - range.location);
    if (actual) *actual = range;
    return [[NSAttributedString alloc] initWithString:[_text substringWithRange:range]];
}

- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual {
    WKWebView *view = _webView;
    if (actual) *actual = NSMakeRange([self hasMarkedText] ? _marked.location : _selection.location, 0);
    if (!_viewportWidth || !view.window) return NSZeroRect;
    NSRect bounds = view.bounds;
    CGFloat scale = NSWidth(bounds) / _viewportWidth;
    NSRect rect = NSMakeRect(NSMinX(bounds) + _caret.origin.x * scale, 0, 1, _caret.size.height * scale);
    rect.origin.y = view.isFlipped ? NSMinY(bounds) + _caret.origin.y * scale
        : NSMaxY(bounds) - (_caret.origin.y + _caret.size.height) * scale;
    return [view.window convertRectToScreen:[view convertRect:rect toView:nil]];
}

- (NSUInteger)characterIndexForPoint:(NSPoint)point {
    NSRect caret = [self firstRectForCharacterRange:_selection actualRange:NULL];
    return NSMouseInRect(point, caret, NO) ? _selection.location : NSNotFound;
}

- (NSWindow *)window { return _webView.window; }
@end

void nolora_install_native_input(void *handle) {
    WKWebView *view = (__bridge WKWebView *)handle;
    NoloraInput *input = [[NoloraInput alloc] initWithWebView:view];
    [view.configuration.userContentController addScriptMessageHandler:input name:InputChannel];
}
