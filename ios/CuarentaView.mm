#import "CuarentaView.h"
#import "CuarentaScene.h"

#import <React/RCTConversions.h>

#import <react/renderer/components/CuarentaViewSpec/ComponentDescriptors.h>
#import <react/renderer/components/CuarentaViewSpec/EventEmitters.h>
#import <react/renderer/components/CuarentaViewSpec/Props.h>
#import <react/renderer/components/CuarentaViewSpec/RCTComponentViewHelpers.h>

#import "RCTFabricComponentsPlugins.h"

using namespace facebook::react;

@implementation CuarentaView {
    SKView * _view;
    CuarentaScene * _scene;
    NSInteger _score;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider
{
    return concreteComponentDescriptorProvider<CuarentaViewComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps = std::make_shared<const CuarentaViewProps>();
    _props = defaultProps;

    _view = [[SKView alloc] init];
    _view.ignoresSiblingOrder = YES;

    _scene = [CuarentaScene sceneWithSize:CGSizeZero];
    [_view presentScene:_scene];

    UITapGestureRecognizer *tap = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(handleTap)];
    [_view addGestureRecognizer:tap];

    self.contentView = _view;
  }

  return self;
}

- (void)handleTap
{
    _score += 1;

    NSDictionary *payload = @{ @"score": @(_score) };
    NSData *data = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSString *payloadString = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];

    if (_eventEmitter) {
        std::dynamic_pointer_cast<const CuarentaViewEventEmitter>(_eventEmitter)
            ->onGameEvent(CuarentaViewEventEmitter::OnGameEvent{
                .type = "score",
                .payload = std::string([payloadString UTF8String]),
            });
    }
}

- (void)updateProps:(Props::Shared const &)props oldProps:(Props::Shared const &)oldProps
{
    const auto &oldViewProps = *std::static_pointer_cast<CuarentaViewProps const>(_props);
    const auto &newViewProps = *std::static_pointer_cast<CuarentaViewProps const>(props);

    if (oldViewProps.color != newViewProps.color) {
        _scene.nodeColor = RCTUIColorFromSharedColor(newViewProps.color);
    }

    [super updateProps:props oldProps:oldProps];
}

- (void)layoutSubviews
{
    [super layoutSubviews];
    _scene.size = _view.bounds.size;
}

@end
