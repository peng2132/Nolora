#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>

static void CheckEdge(const uint8_t *pixel, size_t size, size_t x, size_t y) {
    // macOS provides the icon mask. The artwork must reach the middle of each edge without a light matte.
    if (pixel[3] >= 225 && pixel[0] <= 100 && pixel[1] <= 100 && pixel[2] <= 100) return;
    fprintf(stderr, "I01: %zux%zu edge at (%zu, %zu) has RGBA %u, %u, %u, %u\n",
        size, size, x, y, pixel[0], pixel[1], pixel[2], pixel[3]);
    exit(1);
}

void CheckIcon(const char *path) {
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
    size_t count = source ? CGImageSourceGetCount(source) : 0;
    if (!count) {
        fprintf(stderr, "I01: could not decode %s\n", path);
        exit(1);
    }
    CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    NSMutableIndexSet *sizes = [NSMutableIndexSet indexSet];
    for (size_t index = 0; index < count; index++) {
        CGImageRef image = CGImageSourceCreateImageAtIndex(source, index, NULL);
        size_t size = image ? CGImageGetWidth(image) : 0;
        if (size < 16 || CGImageGetHeight(image) != size) abort();
        [sizes addIndex:size];
        CGContextRef canvas = CGBitmapContextCreate(NULL, size, size, 8, size * 4, color,
            kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        if (!canvas) abort();
        CGContextDrawImage(canvas, CGRectMake(0, 0, size, size), image);
        const uint8_t *pixels = CGBitmapContextGetData(canvas);
        for (size_t axis = size * 3 / 8; axis <= size * 5 / 8; axis++) {
            CheckEdge(pixels + 4 * axis, size, axis, 0);
            CheckEdge(pixels + 4 * ((size - 1) * size + axis), size, axis, size - 1);
            CheckEdge(pixels + 4 * axis * size, size, 0, axis);
            CheckEdge(pixels + 4 * (axis * size + size - 1), size, size - 1, axis);
        }
        CGContextRelease(canvas);
        CGImageRelease(image);
    }
    for (size_t size = 16; size <= 1024; size *= 2) {
        if ([sizes containsIndex:size]) continue;
        fprintf(stderr, "I01: missing %zux%zu icon representation\n", size, size);
        exit(1);
    }
    CGColorSpaceRelease(color);
    CFRelease(source);
    printf("I01: decoded and checked %zu macOS icon representations\n", count);
}
