package com.thekannex.plazmatablet;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.hoho.android.usbserial.driver.CdcAcmSerialDriver;
import com.hoho.android.usbserial.driver.UsbSerialDriver;
import com.hoho.android.usbserial.driver.UsbSerialPort;
import com.hoho.android.usbserial.driver.UsbSerialProber;
import com.hoho.android.usbserial.util.SerialInputOutputManager;

/**
 * FluidNC kartına USB seri bağlantı (usb-serial-for-android):
 *  - list: bağlı USB cihazları {devices:[{deviceId, vendorId, productId, name, serial}]}
 *  - open({deviceId, baud}): izin yoksa ister; açınca DTR/RTS düşük tutulur (kart sıfırlanmasın)
 *  - write({data: base64}), close()
 *  - olaylar: 'data' {data: base64}, 'detached' {}
 */
@CapacitorPlugin(name = "UsbSerial")
public class UsbSerialPlugin extends Plugin implements SerialInputOutputManager.Listener {

    private static final String ACTION_USB_PERMISSION = "com.thekannex.plazmatablet.USB_PERMISSION";
    private static final int WRITE_TIMEOUT_MS = 1000;

    private UsbManager manager;
    private UsbSerialPort port;
    private UsbDeviceConnection connection;
    private SerialInputOutputManager ioManager;
    private int openDeviceId = -1;
    private volatile boolean closing = false;

    private PluginCall pendingOpen;
    private int pendingDeviceId = -1;
    private int pendingBaud = 115200;

    private final BroadcastReceiver permissionReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!ACTION_USB_PERMISSION.equals(intent.getAction())) return;
            PluginCall call = pendingOpen;
            pendingOpen = null;
            if (call == null) return;
            UsbDevice device = findDevice(pendingDeviceId);
            if (device == null || !manager.hasPermission(device)) {
                call.reject("USB izni verilmedi", "PERMISSION");
                return;
            }
            openPort(call, device, pendingBaud);
        }
    };

    private final BroadcastReceiver detachReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!UsbManager.ACTION_USB_DEVICE_DETACHED.equals(intent.getAction())) return;
            UsbDevice device = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
            if (device != null && device.getDeviceId() == openDeviceId) {
                closePort();
                notifyListeners("detached", new JSObject());
            }
        }
    };

    @Override
    public void load() {
        manager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
        ContextCompat.registerReceiver(getContext(), permissionReceiver,
                new IntentFilter(ACTION_USB_PERMISSION), ContextCompat.RECEIVER_NOT_EXPORTED);
        ContextCompat.registerReceiver(getContext(), detachReceiver,
                new IntentFilter(UsbManager.ACTION_USB_DEVICE_DETACHED), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        try { getContext().unregisterReceiver(permissionReceiver); } catch (Exception ignored) { }
        try { getContext().unregisterReceiver(detachReceiver); } catch (Exception ignored) { }
        closePort();
    }

    private UsbDevice findDevice(int deviceId) {
        for (UsbDevice d : manager.getDeviceList().values()) {
            if (d.getDeviceId() == deviceId) return d;
        }
        return null;
    }

    @PluginMethod
    public void list(PluginCall call) {
        JSArray devices = new JSArray();
        for (UsbDevice d : manager.getDeviceList().values()) {
            JSObject o = new JSObject();
            o.put("deviceId", d.getDeviceId());
            o.put("vendorId", d.getVendorId());
            o.put("productId", d.getProductId());
            String name = d.getProductName();
            o.put("name", name != null ? name : d.getDeviceName());
            // Sürücüsü tanınan seri cihaz mı (hub, klavye, bellek değil)
            o.put("serial", UsbSerialProber.getDefaultProber().probeDevice(d) != null);
            devices.put(o);
        }
        JSObject ret = new JSObject();
        ret.put("devices", devices);
        call.resolve(ret);
    }

    @PluginMethod
    public void open(PluginCall call) {
        Integer id = call.getInt("deviceId");
        int baud = call.getInt("baud", 115200);
        if (id == null) {
            call.reject("deviceId gerekli");
            return;
        }
        UsbDevice device = findDevice(id);
        if (device == null) {
            call.reject("USB cihazı bulunamadı", "NOT_FOUND");
            return;
        }
        if (!manager.hasPermission(device)) {
            if (pendingOpen != null) pendingOpen.reject("Yeni açma isteği geldi");
            pendingOpen = call;
            pendingDeviceId = id;
            pendingBaud = baud;
            // Android 12+: sistem niyete ek veri yazdığı için değiştirilebilir olmalı;
            // Android 14+: değiştirilebilir PendingIntent açık (paket adlı) niyet ister
            Intent intent = new Intent(ACTION_USB_PERMISSION).setPackage(getContext().getPackageName());
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
            PendingIntent pi = PendingIntent.getBroadcast(getContext(), 0, intent, flags);
            manager.requestPermission(device, pi);
            return;
        }
        openPort(call, device, baud);
    }

    private void openPort(PluginCall call, UsbDevice device, int baud) {
        closePort();
        try {
            UsbSerialDriver driver = UsbSerialProber.getDefaultProber().probeDevice(device);
            if (driver == null) driver = new CdcAcmSerialDriver(device); // ESP32 yerli USB vb.
            if (driver.getPorts().isEmpty()) throw new Exception("Seri kapı yok");
            UsbDeviceConnection conn = manager.openDevice(device);
            if (conn == null) throw new Exception("Cihaz açılamadı");
            UsbSerialPort p = driver.getPorts().get(0);
            p.open(conn);
            p.setParameters(baud, 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE);
            // DTR/RTS ESP32'de EN/BOOT'a bağlı olabilir: düşük tut, kart sıfırlanmasın.
            // Önce RTS: ara durum DTR=0/RTS=1, ESP32 otomatik sıfırlama koşuludur.
            // Not: ESP32-S3 yerli USB/CDC (0x303A) çıkış görmek için DTR'nin açık olmasını isteyebilir;
            // gerçek kartta doğrulanacak (Görev 12).
            try { p.setRTS(false); } catch (Exception ignored) { }
            try { p.setDTR(false); } catch (Exception ignored) { }
            connection = conn;
            port = p;
            openDeviceId = device.getDeviceId();
            closing = false;
            ioManager = new SerialInputOutputManager(port, this);
            ioManager.start();
            call.resolve();
        } catch (Exception e) {
            closePort();
            call.reject("USB açılamadı: " + e.getMessage(), "OPEN");
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        String data = call.getString("data");
        UsbSerialPort p = port;
        if (p == null) {
            call.reject("Bağlı değil", "CLOSED");
            return;
        }
        try {
            byte[] bytes = Base64.decode(data == null ? "" : data, Base64.DEFAULT);
            if (bytes.length > 0) p.write(bytes, WRITE_TIMEOUT_MS);
            call.resolve();
        } catch (Exception e) {
            call.reject("Yazılamadı: " + e.getMessage(), "WRITE");
        }
    }

    @PluginMethod
    public void close(PluginCall call) {
        closePort();
        call.resolve();
    }

    private synchronized void closePort() {
        closing = true;
        if (ioManager != null) {
            try { ioManager.stop(); } catch (Exception ignored) { }
            ioManager = null;
        }
        if (port != null) {
            try { port.close(); } catch (Exception ignored) { }
            port = null;
        }
        if (connection != null) {
            try { connection.close(); } catch (Exception ignored) { }
            connection = null;
        }
        openDeviceId = -1;
    }

    // SerialInputOutputManager okuma iş parçacığından
    @Override
    public void onNewData(byte[] data) {
        JSObject o = new JSObject();
        o.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
        notifyListeners("data", o);
    }

    @Override
    public void onRunError(Exception e) {
        if (closing) return;
        closePort();
        notifyListeners("detached", new JSObject());
    }
}
