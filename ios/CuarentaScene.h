#import <SpriteKit/SpriteKit.h>
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface CuarentaScene : SKScene

/// Table (background) colour.
@property (nonatomic, strong) UIColor *nodeColor;

/// Loads a card texture from the CuarentaCards resource bundle.
/// `name` is the file stem, e.g. "card_spades_A" or "card_back". Returns nil if missing.
+ (nullable SKTexture *)cardTextureNamed:(NSString *)name;

@end

NS_ASSUME_NONNULL_END
