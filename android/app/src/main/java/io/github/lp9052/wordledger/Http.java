package io.github.lp9052.wordledger;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.json.JSONObject;

/** Web requests for the page, with keys added here so the page never holds them. */
final class Http {
    interface GoogleToken { String get() throws HostError; void forget(String token); }

    private final Secrets secrets;
    private final GoogleToken google;
    private final Map<Integer, HttpURLConnection> open = new ConcurrentHashMap<>();
    Http(Secrets s, GoogleToken g) { secrets = s; google = g; }

    void cancel(int id) { HttpURLConnection c = open.remove(id); if (c != null) c.disconnect(); }

    JSONObject send(int id, JSONObject a) throws Exception {
        URL url = new URL(a.getString("url"));
        String host = url.getPort() < 0 ? url.getHost() : url.getHost() + ":" + url.getPort();
        if (!url.getProtocol().equals("https") && !(url.getProtocol().equals("http") && isHome(url.getHost())))
            throw new HostError("bad_address", "Only https addresses, or servers on your home network, can be used.");
        String token = null;
        if (a.optBoolean("google")) {
            if (!url.getProtocol().equals("https") || !host.equals("www.googleapis.com")) throw new HostError("bad_address", "Not a Google address.");
            token = google.get();
        }
        JSONObject r = once(id, a, url, host, token);
        if (token != null && r.getInt("status") == 401) {
            google.forget(token);
            r = once(id, a, url, host, google.get());
        }
        return r;
    }

    private JSONObject once(int id, JSONObject a, URL url, String host, String token) throws Exception {
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        open.put(id, c);
        try {
            c.setConnectTimeout(20000);
            c.setReadTimeout(180000);
            c.setInstanceFollowRedirects(false); // a key must not follow a redirect to another host
            c.setRequestMethod(a.optString("method", "GET"));
            JSONObject h = a.optJSONObject("headers");
            if (h != null) for (Iterator<String> i = h.keys(); i.hasNext(); ) { String k = i.next(); c.setRequestProperty(k, h.getString(k)); }
            JSONObject s = a.optJSONObject("secret");
            if (s != null) {
                String v = secrets.get(s.getString("name"), host);
                if (v != null) c.setRequestProperty(s.getString("header"), s.optString("prefix") + v);
            }
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            if (a.has("body")) {
                byte[] b = a.getString("body").getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(b.length);
                try (OutputStream o = c.getOutputStream()) { o.write(b); }
            }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) try (InputStream i = in) { byte[] buf = new byte[16384]; int n; while ((n = i.read(buf)) > 0) out.write(buf, 0, n); }
            return new JSONObject().put("status", status).put("body", new String(out.toByteArray(), StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new HostError("offline", e.getMessage());
        } finally {
            open.remove(id, c);
            c.disconnect();
        }
    }

    private static boolean isHome(String host) throws HostError {
        try {
            for (InetAddress i : InetAddress.getAllByName(host)) if (!i.isSiteLocalAddress() && !i.isLoopbackAddress() && !i.isLinkLocalAddress()) return false;
            return true;
        } catch (IOException e) { throw new HostError("offline", e.getMessage()); }
    }
}
