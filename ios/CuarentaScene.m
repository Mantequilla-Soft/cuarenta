#import "CuarentaScene.h"

@implementation CuarentaScene {
    SKShapeNode *_node;
}

- (void)didMoveToView:(SKView *)view
{
    self.backgroundColor = [SKColor blackColor];
    self.scaleMode = SKSceneScaleModeResizeFill;

    if (!_node) {
        _node = [SKShapeNode shapeNodeWithRectOfSize:CGSizeMake(60, 60)
                                          cornerRadius:8];
        _node.strokeColor = [SKColor clearColor];
        [self addChild:_node];

        [_node runAction:[SKAction repeatActionForever:
            [SKAction rotateByAngle:M_PI * 2 duration:2.0]]];
    }

    _node.position = CGPointMake(CGRectGetMidX(self.frame), CGRectGetMidY(self.frame));
    _node.fillColor = self.nodeColor ?: [SKColor systemGreenColor];
}

- (void)setNodeColor:(UIColor *)nodeColor
{
    _nodeColor = nodeColor;
    _node.fillColor = nodeColor;
}

@end
