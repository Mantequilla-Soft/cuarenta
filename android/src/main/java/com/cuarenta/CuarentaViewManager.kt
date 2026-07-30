package com.cuarenta

import android.graphics.Color
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManagerDelegate
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.viewmanagers.CuarentaViewManagerInterface
import com.facebook.react.viewmanagers.CuarentaViewManagerDelegate

@ReactModule(name = CuarentaViewManager.NAME)
class CuarentaViewManager : SimpleViewManager<CuarentaView>(),
  CuarentaViewManagerInterface<CuarentaView> {
  private val mDelegate: ViewManagerDelegate<CuarentaView>

  init {
    mDelegate = CuarentaViewManagerDelegate(this)
  }

  override fun getDelegate(): ViewManagerDelegate<CuarentaView>? {
    return mDelegate
  }

  override fun getName(): String {
    return NAME
  }

  public override fun createViewInstance(context: ThemedReactContext): CuarentaView {
    return CuarentaView(context)
  }

  @ReactProp(name = "color")
  override fun setColor(view: CuarentaView?, color: Int?) {
    view?.setBackgroundColor(color ?: Color.TRANSPARENT)
  }

  companion object {
    const val NAME = "CuarentaView"
  }
}
