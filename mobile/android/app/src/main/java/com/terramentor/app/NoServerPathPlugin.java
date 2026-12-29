package com.terramentor.app;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Takes the name of Capacitor's WebView plugin, whose methods would let the page choose the folder the app is served from. */
@CapacitorPlugin(name = "WebView")
public class NoServerPathPlugin extends Plugin {}
