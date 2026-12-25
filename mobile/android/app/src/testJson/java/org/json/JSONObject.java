package org.json;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Android's own class does nothing outside a phone, so the tests bring the few methods the app reads
 * JSON with. Stricter than the phone's: a value of another kind is an error, never converted.
 */
public class JSONObject {

    private final Map<String, Object> values;
    /** Only what was read as a whole can be written again. */
    private final String text;

    public JSONObject(String text) throws JSONException {
        Object value = JsonText.read(text);
        if (!(value instanceof JSONObject)) throw new JSONException("not an object");
        values = ((JSONObject) value).values;
        this.text = text;
    }

    JSONObject(Map<String, Object> values) {
        this.values = new LinkedHashMap<>(values);
        text = null;
    }

    @Override
    public String toString() {
        if (text == null) throw new UnsupportedOperationException();
        return text;
    }

    public Iterator<String> keys() {
        return values.keySet().iterator();
    }

    public int length() {
        return values.size();
    }

    public boolean has(String name) {
        return values.containsKey(name);
    }

    public Object get(String name) throws JSONException {
        Object value = values.get(name);
        if (value == null) throw new JSONException("no value for " + name);
        return value;
    }

    public String getString(String name) throws JSONException {
        return JsonText.as(String.class, get(name));
    }

    public long getLong(String name) throws JSONException {
        return JsonText.as(Long.class, get(name));
    }

    public int getInt(String name) throws JSONException {
        return Math.toIntExact(getLong(name));
    }

    public JSONObject getJSONObject(String name) throws JSONException {
        return JsonText.as(JSONObject.class, get(name));
    }

    public JSONArray getJSONArray(String name) throws JSONException {
        return JsonText.as(JSONArray.class, get(name));
    }
}
