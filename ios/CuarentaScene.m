#import "CuarentaScene.h"

static NSBundle *CuarentaCardsBundle(void)
{
    static NSBundle *bundle;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSBundle *host = [NSBundle bundleForClass:[CuarentaScene class]];
        NSURL *url = [host URLForResource:@"CuarentaCards" withExtension:@"bundle"]
            ?: [[NSBundle mainBundle] URLForResource:@"CuarentaCards" withExtension:@"bundle"];
        bundle = url ? [NSBundle bundleWithURL:url] : nil;
    });
    return bundle;
}

@implementation CuarentaScene {
    SKSpriteNode *_face;
    SKSpriteNode *_back;
}

+ (SKTexture *)cardTextureNamed:(NSString *)name
{
    NSString *path = [CuarentaCardsBundle() pathForResource:name ofType:@"png"];
    UIImage *image = path ? [UIImage imageWithContentsOfFile:path] : nil;
    if (!image) {
        NSLog(@"[Cuarenta] missing card texture: %@", name);
        return nil;
    }
    SKTexture *texture = [SKTexture textureWithImage:image];
    texture.filteringMode = SKTextureFilteringNearest; // 64x64 pixel art
    return texture;
}

- (void)didMoveToView:(SKView *)view
{
    self.backgroundColor = self.nodeColor ?: [SKColor colorWithRed:0.08 green:0.4 blue:0.2 alpha:1];
    self.scaleMode = SKSceneScaleModeResizeFill;

    if (!_face) {
        SKTexture *face = [CuarentaScene cardTextureNamed:@"card_spades_A"];
        SKTexture *back = [CuarentaScene cardTextureNamed:@"card_back"];
        if (face) { _face = [SKSpriteNode spriteNodeWithTexture:face]; [self addChild:_face]; }
        if (back) { _back = [SKSpriteNode spriteNodeWithTexture:back]; [self addChild:_back]; }
    }
    [self layoutCards];
}

- (void)didChangeSize:(CGSize)oldSize
{
    [self layoutCards];
}

- (void)layoutCards
{
    CGFloat w = self.size.width, h = self.size.height;
    if (w <= 0 || h <= 0) return;
    // Textures are square 64x64; fit two side by side with some margin.
    CGFloat side = MIN(w / 2.4, h * 0.9);
    CGSize size = CGSizeMake(side, side);
    _face.size = size;
    _back.size = size;
    _face.position = CGPointMake(w * 0.3, h / 2);
    _back.position = CGPointMake(w * 0.7, h / 2);
}

- (void)setNodeColor:(UIColor *)nodeColor
{
    _nodeColor = nodeColor;
    self.backgroundColor = nodeColor ?: self.backgroundColor;
}

@end
