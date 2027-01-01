# What the build for the store must leave as it is. Everything else is made smaller, and its names shorter (R8).
# Capacitor, WorkManager, Firebase and the rest bring rules for themselves; these are for what's ours.

# Few, and called by name from outside our code: the page calls the plug-ins' methods, the phone keeps the names of what it still has to do
# (Press.Send, Press.Again) from one version to the next, and the Home Screen, the quick settings and notices call the others.
-keep class uk.co.kanbo.app.** { *; }

# Capacitor finds a plug-in's methods by what's written over them.
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepattributes RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,AnnotationDefault,InnerClasses,EnclosingMethod,Signature

# A crash at Google says which line it was; the file's name isn't needed for that.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
