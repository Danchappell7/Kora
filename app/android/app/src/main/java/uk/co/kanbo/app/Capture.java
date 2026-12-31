package uk.co.kanbo.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * "Add a task" over whatever is on the screen: from the phone's quick settings (AddTile), or with something shared from another app.
 * The function `device` reads the words as Kanbo does everywhere (supabase/functions/_shared/device.ts): "tomorrow at 10".
 */
public class Capture extends AppCompatActivity {

    private static final Pattern LINK = Pattern.compile("https?://\\S+");
    /** The same one however often it's tried, so that it's added once. */
    private final String id = UUID.randomUUID().toString();
    private EditText words, note;
    private TextView why;
    private Button add;
    /** What another app called it. Left as it is, "3 March" in a page's name isn't a date. */
    private String shared = "";

    @Override
    protected void onCreate(Bundle before) {
        super.onCreate(before);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.capture);
        View all = findViewById(R.id.capture_all), sheet = findViewById(R.id.capture_sheet);
        int room = sheet.getPaddingBottom();
        ViewCompat.setOnApplyWindowInsetsListener(all, (view, now) -> {
            Insets kept = now.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime());
            all.setPadding(kept.left, kept.top, kept.right, 0);
            sheet.setPadding(sheet.getPaddingLeft(), sheet.getPaddingTop(), sheet.getPaddingRight(), room + kept.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        words = findViewById(R.id.capture_words);
        note = findViewById(R.id.capture_note);
        why = findViewById(R.id.capture_why);
        add = findViewById(R.id.capture_add);
        all.setOnClickListener((press) -> {
            // (beside the window: closes it, unless something would be lost)
            if (words.getText().toString().trim().equals(shared)) finish();
        });
        findViewById(R.id.capture_cancel).setOnClickListener((press) -> finish());
        JSONObject me = Notices.me(this);
        if (me == null) {
            words.setVisibility(View.GONE);
            note.setVisibility(View.GONE);
            tell(getString(R.string.capture_sign_in));
            add.setText(R.string.capture_open);
            add.setOnClickListener((press) -> {
                startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                finish();
            });
            return;
        }
        if (Intent.ACTION_SEND.equals(getIntent().getAction())) take(getIntent());
        add.setEnabled(!shared.isEmpty());
        words.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable now) {
                add.setEnabled(!now.toString().trim().isEmpty());
            }
        });
        // (one task, in one line that wraps: Return adds it, as in Kanbo)
        words.setHorizontallyScrolling(false);
        words.setMaxLines(4);
        words.setOnEditorActionListener((field, what, key) -> {
            if (add.isEnabled()) add.performClick();
            return true;
        });
        words.requestFocus();
        WindowCompat.getInsetsController(getWindow(), words).show(WindowInsetsCompat.Type.ime());
        add.setOnClickListener((press) -> add(me));
    }

    /** A page, or some words, from another app: what it's called above, the rest and the address in the notes. */
    private void take(Intent from) {
        ((TextView) findViewById(R.id.capture_head)).setText(R.string.capture_share);
        String text = String.valueOf(Notices.or(from.getStringExtra(Intent.EXTRA_TEXT), "")).trim(), name = Notices.or(from.getStringExtra(Intent.EXTRA_SUBJECT), "").trim();
        Matcher found = LINK.matcher(text);
        String link = found.find() ? found.group() : "", rest = text.replace(link, "").trim();
        if (name.isEmpty()) {
            name = rest.split("\n", 2)[0].trim();
            if (name.length() <= 200) rest = rest.substring(Math.min(rest.length(), name.length())).trim();
        }
        if (name.isEmpty() && !link.isEmpty()) name = Notices.or(Uri.parse(link).getHost(), link).replaceFirst("^www\\.", "");
        name = inOneLine(name);
        shared = name.length() > 200 ? name.substring(0, 199).trim() + "…" : name;
        words.setText(shared);
        words.setSelection(shared.length());
        note.setText((rest.equals(shared) ? "" : rest + (rest.isEmpty() || link.isEmpty() ? "" : "\n\n")) + link);
    }

    private void add(JSONObject me) {
        String said = inOneLine(words.getText().toString());
        if (said.isEmpty()) return;
        String body;
        try {
            body = new JSONObject()
                .put(said.equals(shared) ? "title" : "text", said)
                .put("note", note.getText().toString().trim())
                .put("timezone", TimeZone.getDefault().getID())
                .put("at", Instant.now().toString())
                .toString();
        } catch (JSONException never) {
            return;
        }
        why.setVisibility(View.GONE);
        add.setEnabled(false);
        add.setText(R.string.capture_adding);
        Context kanbo = getApplicationContext();
        new Thread(() -> {
            Press.Answer answer = Press.ask(me, "/task", body, id, 8_000);
            runOnUiThread(() -> {
                boolean later = answer.status == 0 || answer.status == 429 || answer.status >= 500;
                if (later && Press.send(kanbo, "/task", body, id, said, "/today", me.optString("user"), "add:" + id)) {
                    Toast.makeText(kanbo, R.string.capture_later, Toast.LENGTH_LONG).show();
                    finish();
                } else if (answer.status >= 200 && answer.status < 300) {
                    Toast.makeText(kanbo, getString(R.string.capture_added, added(answer.words, said)), Toast.LENGTH_LONG).show();
                    TodayWidget.refresh(kanbo);
                    finish();
                } else {
                    add.setText(R.string.capture_add);
                    add.setEnabled(true);
                    String no = "";
                    try {
                        no = new JSONObject(answer.words).optString("message");
                    } catch (JSONException none) {
                        // the plain words then
                    }
                    tell(Notices.or(no, getString(R.string.capture_no)));
                }
            });
        }).start();
    }

    private static String inOneLine(String words) {
        return words.trim().replaceAll("\\s*\\n\\s*", " ");
    }

    private void tell(String no) {
        why.setText(no);
        why.setVisibility(View.VISIBLE);
    }

    /** "Call the printer, tomorrow at 10:00" */
    private static String added(String answer, String said) {
        try {
            JSONObject task = new JSONObject(answer);
            String title = Notices.or(task.optString("title"), said);
            if (task.isNull("date")) return title;
            LocalDate day = LocalDate.parse(task.optString("date"));
            long away = ChronoUnit.DAYS.between(LocalDate.now(), day);
            String when = away == 0 ? "today" : away == 1 ? "tomorrow" : day.format(DateTimeFormatter.ofPattern(away > 1 && away < 7 ? "EEEE" : "d MMMM", Locale.UK));
            return title + ", " + when + (task.isNull("time") ? "" : " at " + task.optString("time"));
        } catch (JSONException | DateTimeParseException unread) {
            return said;
        }
    }
}
