package org.json;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Reads the JSON the app's tests use: no numbers with a fraction, no {@code \\u} in a text. */
final class JsonText {

    private final String text;
    private int at;

    private JsonText(String text) {
        this.text = text;
    }

    static Object read(String text) throws JSONException {
        JsonText reader = new JsonText(text);
        Object value = reader.value();
        reader.space();
        if (reader.at != text.length()) throw new JSONException("more after the end");
        return value;
    }

    static <T> T as(Class<T> kind, Object value) throws JSONException {
        if (!kind.isInstance(value)) throw new JSONException("not a " + kind.getSimpleName() + ": " + value);
        return kind.cast(value);
    }

    private Object value() throws JSONException {
        space();
        char next = peek();
        if (next == '"') return string();
        if (next == '{') return object();
        if (next == '[') return array();
        int from = at;
        while (at < text.length() && "+-.eE0123456789abcdefghijklmnopqrstuvwxyz".indexOf(text.charAt(at)) >= 0) at++;
        String word = text.substring(from, at);
        if (word.equals("true") || word.equals("false")) return Boolean.valueOf(word);
        if (word.equals("null")) return null;
        try {
            return Long.valueOf(word);
        } catch (NumberFormatException e) {
            throw new JSONException("not a value: " + word);
        }
    }

    private JSONObject object() throws JSONException {
        Map<String, Object> values = new LinkedHashMap<>();
        at++;
        for (space(); peek() != '}'; space()) {
            if (!values.isEmpty()) take(',');
            space();
            String name = string();
            space();
            take(':');
            values.put(name, value());
        }
        at++;
        return new JSONObject(values);
    }

    private JSONArray array() throws JSONException {
        List<Object> values = new ArrayList<>();
        at++;
        for (space(); peek() != ']'; space()) {
            if (!values.isEmpty()) take(',');
            values.add(value());
        }
        at++;
        return new JSONArray(values);
    }

    private String string() throws JSONException {
        take('"');
        StringBuilder read = new StringBuilder();
        for (; peek() != '"'; at++) {
            if (peek() == '\\') {
                at++;
                int kind = "\"\\/nrt".indexOf(peek());
                if (kind < 0) throw new JSONException("not an escape: " + peek());
                read.append("\"\\/\n\r\t".charAt(kind));
            } else {
                read.append(peek());
            }
        }
        at++;
        return read.toString();
    }

    private void space() {
        while (at < text.length() && Character.isWhitespace(text.charAt(at))) at++;
    }

    private char peek() throws JSONException {
        if (at >= text.length()) throw new JSONException("ends too early");
        return text.charAt(at);
    }

    private void take(char wanted) throws JSONException {
        if (peek() != wanted) throw new JSONException(wanted + " expected, not " + peek());
        at++;
    }
}
