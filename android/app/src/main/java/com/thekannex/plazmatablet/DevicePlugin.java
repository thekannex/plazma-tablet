package com.thekannex.plazmatablet;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.view.WindowManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Cihaz yardımcıları:
 *  - battery: {level: 0..100, charging}
 *  - keepAwake({on}): kesim sırasında ekranın kapanmasını engeller
 */
@CapacitorPlugin(name = "Device")
public class DevicePlugin extends Plugin {

    @PluginMethod
    public void battery(PluginCall call) {
        try {
            Intent b = getContext().registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (b == null) {
                call.reject("Batarya bilgisi yok");
                return;
            }
            int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            int status = b.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                    || status == BatteryManager.BATTERY_STATUS_FULL;
            JSObject ret = new JSObject();
            ret.put("level", level < 0 || scale <= 0 ? -1 : Math.round(level * 100f / scale));
            ret.put("charging", charging);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Batarya okunamadı: " + e.getMessage());
        }
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }
}
