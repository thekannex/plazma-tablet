package com.thekannex.plazmatablet;

import android.os.Bundle;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(UsbSerialPlugin.class);
        registerPlugin(DevicePlugin.class);
        registerPlugin(UpdatePlugin.class);
        registerPlugin(LocalNetPlugin.class);
        super.onCreate(savedInstanceState);
        hideSystemBars();
    }

    // Tam ekran: M8'de üst durum çubuğu ve alt tuş çubuğu gizlenir (~70 px kazanılır).
    // Kenardan kaydırınca çubuklar bir süre görünür, sonra kendiliğinden kaybolur.
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private void hideSystemBars() {
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        c.hide(WindowInsetsCompat.Type.systemBars());
    }
}
