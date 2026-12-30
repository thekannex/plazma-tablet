package com.thekannex.plazmatablet;

import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.getcapacitor.JSArray;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/**
 * Yerel ağ yardımcıları:
 *  - getLocalAddresses: bütün açık ağ arayüzlerinin IPv4 adresleri (Wi-Fi, tabletin hotspot'u...), tarama için
 *  - upload: dosyayı FluidNC kartının /upload adresine yükler; ilerlemeyi 'uploadProgress' ile bildirir
 */
@CapacitorPlugin(name = "LocalNet")
public class LocalNetPlugin extends Plugin {

    @PluginMethod
    public void getLocalAddresses(PluginCall call) {
        try {
            JSArray list = new JSArray();
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    if (!(ia.getAddress() instanceof Inet4Address)) continue;
                    JSObject o = new JSObject();
                    o.put("ip", ia.getAddress().getHostAddress());
                    o.put("prefix", ia.getNetworkPrefixLength());
                    o.put("iface", ni.getName());
                    list.put(o);
                }
            }
            JSObject ret = new JSObject();
            ret.put("addresses", list);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Ağ arayüzleri okunamadı: " + e.getMessage());
        }
    }

    // { url, name: '/ad.nc', data: base64 } → { text: kartın cevabı }
    @PluginMethod
    public void upload(PluginCall call) {
        final String url = call.getString("url");
        final String name = call.getString("name");
        final String b64 = call.getString("data");
        if (url == null || name == null || b64 == null || !url.startsWith("http://")) {
            call.reject("Yükleme bilgisi eksik");
            return;
        }
        new Thread(() -> {
            HttpURLConnection con = null;
            try {
                byte[] data = Base64.decode(b64, Base64.DEFAULT);
                String b = "----plazma" + System.nanoTime();
                String safe = name.replace("\"", "_").replace("\r", "").replace("\n", "");
                byte[] head = ("--" + b + "\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n/\r\n"
                        + "--" + b + "\r\nContent-Disposition: form-data; name=\"" + safe + "S\"\r\n\r\n" + data.length + "\r\n"
                        + "--" + b + "\r\nContent-Disposition: form-data; name=\"myfile[]\"; filename=\"" + safe + "\"\r\n"
                        + "Content-Type: application/octet-stream\r\n\r\n").getBytes(StandardCharsets.UTF_8);
                byte[] tail = ("\r\n--" + b + "--\r\n").getBytes(StandardCharsets.UTF_8);
                con = (HttpURLConnection) new URL(url).openConnection();
                con.setRequestMethod("POST");
                con.setConnectTimeout(5000);
                con.setReadTimeout(30000);
                con.setDoOutput(true);
                con.setUseCaches(false);
                con.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + b);
                con.setFixedLengthStreamingMode((long) head.length + data.length + tail.length);
                try (OutputStream out = con.getOutputStream()) {
                    out.write(head);
                    int done = 0;
                    while (done < data.length) {
                        int n = Math.min(4096, data.length - done);
                        out.write(data, done, n);
                        done += n;
                        JSObject p = new JSObject();
                        p.put("done", done);
                        p.put("total", data.length);
                        notifyListeners("uploadProgress", p);
                    }
                    out.write(tail);
                }
                int code = con.getResponseCode();
                InputStream in = code >= 400 ? con.getErrorStream() : con.getInputStream();
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] buf = new byte[4096];
                    int n;
                    while ((n = in.read(buf)) > 0) body.write(buf, 0, n);
                    in.close();
                }
                if (code < 200 || code >= 300) {
                    call.reject("Dosya karta yüklenemedi (HTTP " + code + ")");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("text", body.toString("UTF-8"));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Dosya karta yüklenemedi: " + e.getMessage());
            } finally {
                if (con != null) con.disconnect();
            }
        }).start();
    }
}
