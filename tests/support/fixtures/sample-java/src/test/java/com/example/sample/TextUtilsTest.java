package com.example.sample;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class TextUtilsTest {

    @Test
    void shoutsInUpperCase() {
        assertEquals("HELLO", TextUtils.shout("hello"));
    }
}
