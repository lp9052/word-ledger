package io.github.lp9052.wordledger;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.speech.SpeechRecognizer;
import android.util.AtomicFile;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;
import androidx.core.content.FileProvider;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/** One full-screen page served from inside the app, and the bridge that gives it what a page cannot do by itself. */
public final class MainActivity extends Activity implements Http.GoogleToken {
    private static final String TAG = "WordLedger", HOST = "appassets.androidplatform.net", HOME = "https://" + HOST + "/index.html";
    private static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'";
    private static final int PICK = 1, SAVE = 2, GOOGLE = 3, MIC = 4;

    private WebView web;
    private Voice voice;
    private Secrets secrets;
    private Http http;
    private final ExecutorService work = Executors.newCachedThreadPool(), disk = Executors.newSingleThreadExecutor();
    private volatile String token;
    private boolean pageReady;
    private String incoming, saveText;
    private int saveId, googleId, micId;
    private ValueCallback<Uri[]> picking;
    private Uri photo;

    // ---------- screen ----------

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        secrets = new Secrets(this);
        http = new Http(secrets, this);
        voice = new Voice(this, this::event);
        FrameLayout root = new FrameLayout(this);
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            return v.onApplyWindowInsets(in);
        });
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false); else root.setFitsSystemWindows(true);
        setContentView(root);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.paper));
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        web.addJavascriptInterface(new Bridge(), "AndroidHost");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chooser());
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        if (state == null) take(getIntent());
        web.loadUrl(HOME);
    }

    /** Dark mode can change in the middle of a quiz, so the page is recoloured in place instead of being started again. */
    @SuppressWarnings("deprecation")
    @Override public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        boolean dark = (c.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int paper = getColor(R.color.paper);
        getWindow().setBackgroundDrawable(new ColorDrawable(paper));
        web.setBackgroundColor(paper);
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            int bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController w = decor.getWindowInsetsController();
            if (w != null) w.setSystemBarsAppearance(dark ? 0 : bars, bars);
        } else {
            int bars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR, now = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(dark ? now & ~bars : now | bars);
        }
        try { event("theme", new JSONObject().put("dark", dark)); } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    private void back() {
        web.evaluateJavascript("window.__host?__host.back():false", r -> { if (!"true".equals(r)) moveTaskToBack(true); });
    }

    @SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { back(); }

    @Override protected void onResume() { super.onResume(); event("resume", new JSONObject()); }
    @Override protected void onPause() { event("pause", new JSONObject()); super.onPause(); }
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); take(i); }

    @Override protected void onDestroy() {
        voice.close();
        if (picking != null) { picking.onReceiveValue(null); picking = null; }
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        web = null;
        work.shutdown();
        disk.shutdown();
        super.onDestroy();
    }

    /** Text selected or shared in another app. */
    private void take(Intent i) {
        if (i == null) return;
        CharSequence t = Intent.ACTION_PROCESS_TEXT.equals(i.getAction()) ? i.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)
                : Intent.ACTION_SEND.equals(i.getAction()) ? i.getCharSequenceExtra(Intent.EXTRA_TEXT) : null;
        if (t == null) return;
        incoming = t.length() > 2000 ? t.subSequence(0, 2000).toString() : t.toString();
        deliver();
    }

    private void deliver() {
        if (!pageReady || incoming == null) return;
        try { event("incoming", new JSONObject().put("text", incoming)); } catch (JSONException e) { throw new IllegalStateException(e); }
        incoming = null;
    }

    private final class Pages extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!HOST.equals(u.getHost()) || !"https".equals(u.getScheme())) return "blob".equals(u.getScheme()) || "data".equals(u.getScheme()) ? null : answer(403, "Blocked", "text/plain", new ByteArrayInputStream(new byte[0]));
            String p = u.getPath() == null ? "" : u.getPath();
            try {
                return answer(200, "OK", type(p), getAssets().open("www" + p));
            } catch (IOException e) {
                return answer(404, "Not Found", "text/plain", new ByteArrayInputStream(new byte[0]));
            }
        }
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (HOST.equals(u.getHost()) && "https".equals(u.getScheme())) return false;
            if ("https".equals(u.getScheme())) try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); } catch (ActivityNotFoundException e) { Log.w(TAG, "no browser", e); }
            return true;
        }
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) { recreate(); return true; }
    }

    private static String type(String p) {
        return p.endsWith(".html") ? "text/html" : p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : p.endsWith(".json") ? "application/json" : p.endsWith(".woff2") ? "font/woff2" : "application/octet-stream";
    }
    private static WebResourceResponse answer(int code, String reason, String type, java.io.InputStream body) {
        Map<String, String> h = new HashMap<>();
        h.put("Content-Security-Policy", CSP);
        h.put("Cache-Control", "no-cache");
        return new WebResourceResponse(type, type.startsWith("font") ? null : "utf-8", code, reason, h, body);
    }

    // ---------- choosing a photo or a file ----------

    private final class Chooser extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (picking != null) picking.onReceiveValue(null);
            picking = cb;
            photo = null;
            String[] accept = p.getAcceptTypes();
            boolean image = accept != null && accept.length > 0 && accept[0].startsWith("image/");
            Intent pick = new Intent(image ? Intent.ACTION_GET_CONTENT : Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(image ? "image/*" : "*/*");
            Intent show = pick;
            if (image) {
                show = Intent.createChooser(pick, "Photo of a word list");
                try {
                    File dir = new File(getCacheDir(), "photos");
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder for photos");
                    photo = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", new File(dir, "list.jpg"));
                    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, photo).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    cam.setClipData(android.content.ClipData.newRawUri("", photo));
                    if (cam.resolveActivity(getPackageManager()) != null) show.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cam});
                    File old = new File(dir, "list.jpg");
                    if (old.exists() && !old.delete()) Log.w(TAG, "old photo stays");
                } catch (IOException e) { Log.w(TAG, "camera", e); photo = null; }
            }
            try { startActivityForResult(show, PICK); return true; } catch (ActivityNotFoundException e) { picking = null; return false; }
        }
        @Override public boolean onConsoleMessage(android.webkit.ConsoleMessage m) { if (BuildConfig.DEBUG) Log.d(TAG, m.message() + " @" + m.lineNumber()); return true; }
    }

    @Override protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == PICK && picking != null) {
            Uri u = result != RESULT_OK ? null : data != null && data.getData() != null ? data.getData() : photo;
            picking.onReceiveValue(u == null ? null : new Uri[]{u});
            picking = null;
        } else if (req == SAVE) {
            final int id = saveId; final String text = saveText; saveText = null;
            Uri u = result == RESULT_OK && data != null ? data.getData() : null;
            if (u == null || text == null) { fail(id, new HostError("cancelled", "")); return; }
            run(id, disk, () -> {
                try (OutputStream o = getContentResolver().openOutputStream(u, "wt")) {
                    if (o == null) throw new IOException("no file");
                    o.write(text.getBytes(StandardCharsets.UTF_8));
                }
                return new JSONObject().put("saved", true);
            });
        } else if (req == GOOGLE) {
            try {
                if (data == null) throw new HostError("cancelled", "");
                accept(Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(data));
                reply(googleId, true, new JSONObject());
            } catch (ApiException e) { fail(googleId, google(e)); } catch (HostError e) { fail(googleId, e); }
        }
    }

    @Override public void onRequestPermissionsResult(int req, String[] names, int[] got) {
        super.onRequestPermissionsResult(req, names, got);
        if (req != MIC) return;
if (got.length > 0 && got[0] == PackageManager.PERMISSION_GRANTED) { voice.listen(); reply(micId, true, new JSONObject()); }
        else fail(micId, new HostError("not_granted", ""));
    }

    // ---------- Google Drive permission ----------

    private static AuthorizationRequest driveRequest() {
        return new AuthorizationRequest.Builder().setRequestedScopes(Collections.singletonList(new Scope("https://www.googleapis.com/auth/drive.file"))).build();
    }
    private void accept(AuthorizationResult r) throws HostError {
        if (r.getAccessToken() == null) throw new HostError("not_granted", "");
        token = r.getAccessToken();
    }
    private static HostError google(Exception e) {
        String m = String.valueOf(e.getMessage());
        int c = e instanceof ApiException ? ((ApiException) e).getStatusCode() : 0;
        Log.w(TAG, "google " + c + " " + m);
        if (c == CommonStatusCodes.DEVELOPER_ERROR || m.contains("28444")) return new HostError("not_registered", m);
        if (c == CommonStatusCodes.CANCELED) return new HostError("cancelled", m);
        if (c == CommonStatusCodes.NETWORK_ERROR || c == CommonStatusCodes.TIMEOUT) return new HostError("offline", m);
        if (c == CommonStatusCodes.API_NOT_CONNECTED) return new HostError("unavailable", m);
        return new HostError("error", m);
    }
    private void connectGoogle(int id) {
        Identity.getAuthorizationClient(this).authorize(driveRequest()).addOnSuccessListener(this, r -> {
            try {
                if (r.hasResolution() && r.getPendingIntent() != null) { googleId = id; startIntentSenderForResult(r.getPendingIntent().getIntentSender(), GOOGLE, null, 0, 0, 0); return; }
                accept(r);
                reply(id, true, new JSONObject());
            } catch (HostError e) { fail(id, e); } catch (android.content.IntentSender.SendIntentException e) { fail(id, google(e)); }
        }).addOnFailureListener(this, e -> fail(id, google(e)));
    }
    /** Called off the main thread. Never shows anything: if Google wants the person, the page says so. */
    @Override public String get() throws HostError {
        String t = token;
        if (t != null) return t;
        try {
            AuthorizationResult r = Tasks.await(Identity.getAuthorizationClient(getApplicationContext()).authorize(driveRequest()), 30, TimeUnit.SECONDS);
            if (r.hasResolution()) throw new HostError("needs_reauth", "");
            accept(r);
            return token;
        } catch (ExecutionException e) { throw google(e.getCause() instanceof Exception ? (Exception) e.getCause() : e);
        } catch (InterruptedException | java.util.concurrent.TimeoutException e) { throw new HostError("offline", ""); }
    }
    @Override public void forget(String t) {
        token = null;
        try { Tasks.await(Identity.getAuthorizationClient(getApplicationContext()).clearToken(ClearTokenRequest.builder().setToken(t).build()), 15, TimeUnit.SECONDS); }
        catch (ExecutionException | InterruptedException | java.util.concurrent.TimeoutException e) { Log.w(TAG, "clear token", e); }
    }

    // ---------- bridge ----------

    private interface Job { JSONObject run() throws Exception; }
    private void run(int id, ExecutorService on, Job job) {
        on.execute(() -> {
            try { reply(id, true, job.run()); }
            catch (HostError e) { fail(id, e); }
            catch (Exception e) { Log.w(TAG, "bridge", e); fail(id, new HostError("error", e.getMessage())); }
        });
    }
    private void fail(int id, HostError e) {
        try { reply(id, false, new JSONObject().put("code", e.code).put("message", e.getMessage())); } catch (JSONException x) { throw new IllegalStateException(x); }
    }
    private void reply(int id, boolean ok, JSONObject v) { js("window.__host&&__host.reply(" + id + "," + ok + "," + v + ")"); }
    private void event(String name, JSONObject v) { js("window.__host&&__host.event(" + JSONObject.quote(name) + "," + v + ")"); }
    private void js(String code) { runOnUiThread(() -> { if (web != null) web.evaluateJavascript(code, null); }); }
    private File copyFile() { return new File(new File(getFilesDir(), "copy"), "words.json"); }

    private final class Bridge {
        @JavascriptInterface public void call(int id, String method, String json) {
            final JSONObject a;
            try { a = new JSONObject(json); } catch (JSONException e) { fail(id, new HostError("error", "bad call")); return; }
            switch (method) {
                case "http": run(id, work, () -> http.send(id, a)); break;
                case "cancel": work.execute(() -> http.cancel(a.optInt("id"))); break;
                case "secretSet": run(id, disk, () -> { secrets.set(a.getString("name"), a.getString("value"), a.getString("host")); return new JSONObject(); }); break;
                case "secretHas": run(id, disk, () -> new JSONObject().put("has", secrets.has(a.getString("name")))); break;
                case "secretClear": run(id, disk, () -> { secrets.clear(a.getString("name")); return new JSONObject(); }); break;
                case "snapshotWrite": run(id, disk, () -> { write(a.getString("text")); return new JSONObject(); }); break;
                case "snapshotRead": run(id, disk, () -> new JSONObject().put("text", copyFile().exists() ? new String(new AtomicFile(copyFile()).readFully(), StandardCharsets.UTF_8) : "")); break;
                default: runOnUiThread(() -> { if (web != null) onMain(id, method, a); });
            }
        }
    }
    private void write(String text) throws IOException {
        File f = copyFile(), dir = f.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder");
        AtomicFile out = new AtomicFile(f);
        FileOutputStream o = out.startWrite();
        try { o.write(text.getBytes(StandardCharsets.UTF_8)); out.finishWrite(o); } catch (IOException e) { out.failWrite(o); throw e; }
    }
    private void onMain(int id, String method, JSONObject a) {
        try {
            switch (method) {
                case "info": reply(id, true, new JSONObject().put("platform", "android").put("version", BuildConfig.VERSION_NAME).put("speech", SpeechRecognizer.isRecognitionAvailable(this))); return;
                case "ready": pageReady = true; reply(id, true, new JSONObject()); deliver(); return;
                case "ttsSpeak": voice.speak(a.getString("text")); break;
                case "sttStop": voice.stopListening(); break;
                case "sttStart":
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { micId = id; requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC); return; }
                    voice.listen();
                    break;
                case "googleConnect": connectGoogle(id); return;
                case "googleDisconnect": token = null; break;
                case "saveFile":
                    saveId = id; saveText = a.getString("text");
                    startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(a.getString("mime")).putExtra(Intent.EXTRA_TITLE, a.getString("name")), SAVE);
                    return;
                default: fail(id, new HostError("unavailable", method)); return;
            }
            reply(id, true, new JSONObject());
        } catch (JSONException | ActivityNotFoundException e) { fail(id, new HostError("error", e.getMessage())); }
    }
}
