package com.terramentor.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class ReviewWidgetTest {

    @Test
    public void theLargestLookThatFitsTheHeight() {
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(0, 1));
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(83, 1));
        assertEquals(R.layout.review_widget, ReviewWidget.layoutFor(84, 1));
        assertEquals(R.layout.review_widget, ReviewWidget.layoutFor(159, 1));
        assertEquals(R.layout.review_widget_tall, ReviewWidget.layoutFor(160, 1));
    }

    @Test
    public void largerTextNeedsMoreHeight() {
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(100, 1.3f));
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(160, 2));
        assertEquals(R.layout.review_widget, ReviewWidget.layoutFor(168, 2));
        assertEquals(R.layout.review_widget_tall, ReviewWidget.layoutFor(320, 2));
    }
}
