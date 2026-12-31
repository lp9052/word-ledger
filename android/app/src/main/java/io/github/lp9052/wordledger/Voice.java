package io.github.lp9052.wordledger;

import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.ArrayList;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

/** The phone's own voice and speech recognition. Everything here runs on the main thread except the voice callbacks. */
final class Voice {
    interface Events { void emit(String name, JSONObject payload); }

    private final Context context;
    private final Events events;
    private TextToSpeech tts;
    private boolean ttsReady;
    private String waiting;
    private SpeechRecognizer ear;

    Voice(Context c, Events e) { context = c; events = e; }

    private void emit(String name, String... kv) {
        JSONObject o = new JSONObject();
        try { for (int i = 0; i < kv.length; i += 2) o.put(kv[i], kv[i + 1]); } catch (JSONException e) { throw new IllegalStateException(e); }
        events.emit(name, o);
    }

    void speak(String text) {
        if (tts == null) {
            waiting = text;
            tts = new TextToSpeech(context, status -> {
                if (status != TextToSpeech.SUCCESS) { tts = null; emit("tts", "state", "idle"); return; }
                tts.setLanguage(Locale.US);
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) { emit("tts", "state", "speaking"); }
                    @Override public void onDone(String id) { emit("tts", "state", "idle"); }
                    @Override public void onError(String id) { emit("tts", "state", "idle"); }
                    @Override public void onStop(String id, boolean interrupted) { emit("tts", "state", "idle"); }
                });
                ttsReady = true;
                if (waiting != null) say(waiting);
            });
        } else if (ttsReady) say(text);
        else waiting = text;
    }

    private void say(String text) { waiting = null; tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "w" + System.nanoTime()); }

    void listen() {
        if (ear != null) ear.destroy();
        final SpeechRecognizer me = ear = SpeechRecognizer.createSpeechRecognizer(context);
        me.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle b) { emit("stt", "type", "state", "state", "listening"); }
            @Override public void onPartialResults(Bundle b) { String t = best(b); if (!t.isEmpty()) emit("stt", "type", "partial", "text", t); }
            @Override public void onResults(Bundle b) { emit("stt", "type", "final", "text", best(b)); done(me); }
            @Override public void onError(int e) {
                String c = e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "no_speech"
                        : e == SpeechRecognizer.ERROR_NETWORK || e == SpeechRecognizer.ERROR_NETWORK_TIMEOUT ? "offline" : "error";
                emit("stt", "type", "error", "code", c);
                done(me);
            }
            @Override public void onBeginningOfSpeech() {}
            @Override public void onRmsChanged(float v) {}
            @Override public void onBufferReceived(byte[] b) {}
            @Override public void onEndOfSpeech() {}
            @Override public void onEvent(int t, Bundle b) {}
        });
        me.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true));
    }

    private static String best(Bundle b) {
        ArrayList<String> r = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return r == null || r.isEmpty() || r.get(0) == null ? "" : r.get(0);
    }

    private void done(SpeechRecognizer r) {
        if (r != ear) return;
        r.destroy();
        ear = null;
        emit("stt", "type", "state", "state", "idle");
    }

    void stopListening() { if (ear != null) ear.stopListening(); }

    void close() {
        if (ear != null) { ear.destroy(); ear = null; }
        if (tts != null) { tts.shutdown(); tts = null; ttsReady = false; }
    }
}
