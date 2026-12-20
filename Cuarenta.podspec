require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "Cuarenta"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/josemena79/cuarenta.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift,cpp}"
  s.private_header_files = "ios/**/*.h"
  s.frameworks = "SpriteKit"

  # Kenney CC0 card art (+ its License.txt) ships as a resource bundle so it
  # lands in the host app regardless of static/dynamic linkage.
  s.resource_bundles = {
    "CuarentaCards" => ["ios/Resources/Cards/*.{png,txt}"]
  }

  install_modules_dependencies(s)
end
