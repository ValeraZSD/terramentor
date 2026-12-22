package org.json;

import java.util.List;

/** See {@link JSONObject}. */
public class JSONArray {

    private final List<Object> values;

    JSONArray(List<Object> values) {
        this.values = values;
    }

    public int length() {
        return values.size();
    }

    public String getString(int index) throws JSONException {
        if (index >= values.size()) throw new JSONException("no value at " + index);
        return JsonText.as(String.class, values.get(index));
    }
}
