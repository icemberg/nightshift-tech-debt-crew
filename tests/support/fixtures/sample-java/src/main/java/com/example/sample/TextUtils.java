package com.example.sample;

/** Text helpers. The SonarQube issues in this class are deliberate test data. */
public class TextUtils {

    public static String shout(String text) {
        int length = text.length();
        System.out.println("Shouting: " + text);
        return text.toUpperCase();
    }
}
