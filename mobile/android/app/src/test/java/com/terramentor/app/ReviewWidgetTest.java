package com.terramentor.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class ReviewWidgetTest {

    @Test
    public void theLargestLookThatFits() {
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(110, 0, 1));
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(280, 83, 1));
        assertEquals(R.layout.review_widget, ReviewWidget.layoutFor(150, 84, 1));
        assertEquals(R.layout.review_widget, ReviewWidget.layoutFor(280, 175, 1));
        assertEquals(R.layout.review_widget_tall, ReviewWidget.layoutFor(110, 176, 1));
        assertEquals(R.layout.review_widget_tall, ReviewWidget.layoutFor(219, 230, 1));
        assertEquals(R.layout.review_widget_large, ReviewWidget.layoutFor(220, 176, 1));
    }

    /** Two counts beside each other need the width for their words. */
    @Test
    public void aNarrowWidgetHasThemInTwoLines() {
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(149, 100, 1));
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(110, 175, 1));
    }

    @Test
    public void largerTextNeedsMoreRoom() {
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(280, 100, 1.3f));
        assertEquals(R.layout.review_widget_low, ReviewWidget.layoutFor(190, 110, 1.3f));
        assertEquals(R.layout.review_widget, ReviewWidget.layoutFor(195, 110, 1.3f));
        assertEquals(R.layout.review_widget, ReviewWidget.layoutFor(300, 168, 2));
        assertEquals(R.layout.review_widget_tall, ReviewWidget.layoutFor(280, 352, 2));
        assertEquals(R.layout.review_widget_large, ReviewWidget.layoutFor(440, 352, 2));
    }
}
