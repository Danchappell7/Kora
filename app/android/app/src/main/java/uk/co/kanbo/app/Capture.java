package uk.co.kanbo.app;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.text.Editable;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.text.style.ForegroundColorSpan;
import android.text.style.RelativeSizeSpan;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Menu;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.widget.PopupMenu;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * "Add a task" over whatever is on the screen: from the phone's quick settings (AddTile), or with something shared from another app.
 * The function `device` reads the words as Kanbo does everywhere (supabase/functions/_shared/device.ts): "tomorrow at 10".
 */
public class Capture extends AppCompatActivity {

    private static final Pattern LINK = Pattern.compile("https?://\\S+");
    /** The same one however often it's tried, so that it's added once: also when the phone closes this window for a while, and brings it back. */
    private String id = UUID.randomUUID().toString();
    private EditText words, note;
    private TextView why;
    private Button add;
    /** What another app called it. Left as it is, "3 March" in a page's name isn't a date. */
    private String shared = "", sharedNote = "";
    /** Its pictures and files, once they've been copied; `bringing` until then. `kept`: they're to go on a task, and stay when this window goes. */
    private Taking taken;
    private boolean bringing, kept;
    /** What was chosen under the notes: how many days from today, and a project's id ("": Personal, as always). */
    private Button whenIs, whereIs;
    private JSONArray places = new JSONArray();
    private int when = Places.NEVER;
    private String where = "";

    @Override
    protected void onCreate(Bundle before) {
        super.onCreate(before);
        if (before != null) {
            id = before.getString("id", id);
            when = before.getInt("when", when);
            where = before.getString("where", where);
            kept = before.getBoolean("kept", kept);
        }
        if (kept) {
            // (the phone made this window anew just after Add, for larger letters, say. It's kept, so there's nothing more to do here: it's asked for
            // once more, should the window before this one have gone with its answer)
            JSONObject it = Brought.read(this, id);
            if (it != null) Press.sendTask(getApplicationContext(), id, it.optString("user"));
            Toast.makeText(getApplicationContext(), R.string.capture_adding, Toast.LENGTH_SHORT).show();
            finish();
            return;
        }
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
            if (words.getText().toString().trim().equals(shared) && note.getText().toString().trim().equals(sharedNote) && when == Places.NEVER && where.isEmpty()) finish();
        });
        findViewById(R.id.capture_cancel).setOnClickListener((press) -> finish());
        JSONObject me = Notices.me(this);
        if (me == null) {
            words.setVisibility(View.GONE);
            note.setVisibility(View.GONE);
            findViewById(R.id.capture_choose).setVisibility(View.GONE);
            tell(getString(R.string.capture_sign_in));
            add.setText(R.string.capture_open);
            add.setOnClickListener((press) -> {
                startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                finish();
            });
            return;
        }
        if (Intent.ACTION_SEND.equals(getIntent().getAction()) || Intent.ACTION_SEND_MULTIPLE.equals(getIntent().getAction())) take(getIntent());
        choose(me.optString("user"));
        ripe();
        words.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable now) {
                ripe();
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

    /** What's typed, the phone keeps by itself. */
    @Override
    protected void onSaveInstanceState(@NonNull Bundle now) {
        super.onSaveInstanceState(now);
        now.putString("id", id);
        now.putInt("when", when);
        now.putString("where", where);
        now.putBoolean("kept", kept);
    }

    /** "When" and "Where", each a menu of the phone's own over the window: the keyboard stays where it is. Without a list from Kanbo it isn't asked where. */
    private void choose(String user) {
        whenIs = findViewById(R.id.capture_when);
        whereIs = findViewById(R.id.capture_where);
        places = Places.kept(this, user);
        whereIs.setVisibility(places.length() == 0 ? View.GONE : View.VISIBLE);
        int day = 0, at = -1;
        for (int i = 0; i < Places.DAYS.length; i++) if (Places.DAYS[i] == when) day = i;
        for (int i = 0; i < places.length(); i++) if (places.optJSONObject(i).optString("id").equals(where)) at = i;
        if (at < 0) where = ""; // (it isn't among them any more)
        chosen(whenIs, R.string.capture_when, getString(Places.CALLED[day]));
        chosen(whereIs, R.string.capture_where, at < 0 ? getString(R.string.capture_personal) : places.optJSONObject(at).optString("name"));
        whenIs.setOnClickListener((press) -> {
            PopupMenu menu = new PopupMenu(this, whenIs);
            for (int i = 0; i < Places.DAYS.length; i++) menu.getMenu().add(Menu.NONE, i, i, Places.CALLED[i]).setCheckable(true).setChecked(when == Places.DAYS[i]);
            menu.getMenu().setGroupCheckable(Menu.NONE, true, true);
            menu.setOnMenuItemClickListener((one) -> {
                when = Places.DAYS[one.getItemId()];
                chosen(whenIs, R.string.capture_when, one.getTitle());
                return true;
            });
            menu.show();
        });
        whereIs.setOnClickListener((press) -> {
            PopupMenu menu = new PopupMenu(this, whereIs);
            menu.getMenu().add(Menu.NONE, 0, 0, R.string.capture_personal).setCheckable(true).setChecked(where.isEmpty());
            for (int i = 0; i < places.length(); i++) {
                JSONObject one = places.optJSONObject(i);
                String team = one.optString("team");
                menu.getMenu().add(Menu.NONE, i + 1, i + 1, team.isEmpty() ? one.optString("name") : getString(R.string.capture_place, one.optString("name"), team)).setCheckable(true).setChecked(where.equals(one.optString("id")));
            }
            menu.getMenu().setGroupCheckable(Menu.NONE, true, true);
            menu.setOnMenuItemClickListener((item) -> {
                JSONObject one = places.optJSONObject(item.getItemId() - 1);
                where = one == null ? "" : one.optString("id");
                chosen(whereIs, R.string.capture_where, one == null ? item.getTitle() : one.optString("name"));
                return true;
            });
            menu.show();
        });
    }

    /** Two lines: what it's about, small, and what was chosen. */
    private void chosen(Button which, int about, CharSequence what) {
        String called = getString(about);
        SpannableString both = new SpannableString(called + "\n" + what);
        both.setSpan(new RelativeSizeSpan(0.8f), 0, called.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        both.setSpan(new ForegroundColorSpan(getColor(R.color.sheet_quiet)), 0, called.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        which.setText(both);
        which.setContentDescription(getString(R.string.capture_chosen, called, what));
    }

    /** There's something to add, and what came with it is here. */
    private void ripe() {
        add.setEnabled(!bringing && !words.getText().toString().trim().isEmpty());
    }

    /** What another app sent under this name. (Words with bold or links in them aren't a String, and asked for as one they'd be missing) */
    private static String sent(Intent from, String name) {
        CharSequence all = from.getCharSequenceExtra(name);
        return all == null ? "" : all.toString().trim();
    }

    /** A page, or some words, from another app: what it's called above, the rest and the address in the notes. */
    private void take(Intent from) {
        ((TextView) findViewById(R.id.capture_head)).setText(R.string.capture_share);
        String text = sent(from, Intent.EXTRA_TEXT), name = sent(from, Intent.EXTRA_SUBJECT);
        List<Uri> files = Taking.in(from);
        if (!files.isEmpty()) name = ""; // (what an app calls a picture says nothing: what's to be done with it is asked)
        Matcher found = LINK.matcher(text);
        // (only that one moves out of the words: another address may begin with it)
        String link = found.find() ? found.group() : "", rest = link.isEmpty() ? text : (text.substring(0, found.start()) + text.substring(found.end())).trim();
        if (name.isEmpty()) {
            name = rest.split("\n", 2)[0].trim();
            if (name.length() <= 200) rest = rest.substring(Math.min(rest.length(), name.length())).trim();
        }
        if (name.isEmpty() && !link.isEmpty() && files.isEmpty()) name = Notices.or(Uri.parse(link).getHost(), link).replaceFirst("^www\\.", "");
        name = inOneLine(name);
        shared = name.length() > 200 ? name.substring(0, 199).trim() + "…" : name;
        words.setText(shared);
        words.setSelection(shared.length());
        sharedNote = ((rest.equals(shared) ? "" : rest + (rest.isEmpty() || link.isEmpty() ? "" : "\n\n")) + link).trim();
        note.setText(sharedNote);
        if (!files.isEmpty()) bring(files);
    }

    /** Pictures and files are copied at once: Kanbo may read them only while this window is open. */
    private void bring(List<Uri> files) {
        Context kanbo = getApplicationContext();
        String said = getIntent().getType();
        bringing = true;
        findViewById(R.id.capture_bringing).setVisibility(View.VISIBLE);
        new Thread(() -> {
            Taking now = Taking.take(kanbo, files, said, id);
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) {
                    // (not when the phone is only making it anew: the next window fills the same folder)
                    if (isFinishing()) Brought.drop(kanbo, id);
                    return;
                }
                bringing = false;
                taken = now;
                findViewById(R.id.capture_bringing).setVisibility(View.GONE);
                show(now);
                if (shared.isEmpty() && !now.name.isEmpty()) {
                    shared = now.name;
                    // (what was typed meanwhile stays)
                    if (words.getText().toString().trim().isEmpty()) {
                        words.setText(shared);
                        words.setSelection(words.length());
                    }
                }
                ripe();
            });
        }).start();
    }

    /** What came along, to be seen before it's added, and when it will be there. */
    private void show(Taking now) {
        LinearLayout row = findViewById(R.id.capture_files);
        float dp = getResources().getDisplayMetrics().density;
        for (int i = 0; i < now.files.length(); i++) {
            Bitmap look = now.looks.get(i);
            JSONObject file = now.files.optJSONObject(i);
            String name = file == null ? "" : file.optString("name");
            View one;
            if (look != null) {
                ImageView picture = new ImageView(this);
                picture.setImageBitmap(look);
                picture.setScaleType(ImageView.ScaleType.CENTER_CROP);
                picture.setContentDescription(getString(R.string.capture_picture_is, name));
                one = picture;
            } else {
                TextView called = new TextView(this);
                called.setText(name);
                called.setContentDescription(getString(R.string.capture_file_is, name));
                called.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                called.setTextColor(getColor(R.color.sheet_ink));
                called.setMaxLines(2);
                called.setEllipsize(TextUtils.TruncateAt.END);
                called.setMaxWidth(Math.round(200 * dp));
                called.setGravity(Gravity.CENTER_VERTICAL);
                called.setPadding(Math.round(12 * dp), 0, Math.round(12 * dp), 0);
                one = called;
            }
            one.setBackgroundResource(R.drawable.sheet_piece);
            one.setClipToOutline(true);
            LinearLayout.LayoutParams place = new LinearLayout.LayoutParams(look == null ? LinearLayout.LayoutParams.WRAP_CONTENT : Math.round(64 * dp), Math.round(64 * dp));
            place.setMarginEnd(Math.round(8 * dp));
            row.addView(one, place);
        }
        if (now.files.length() > 0) findViewById(R.id.capture_files_row).setVisibility(View.VISIBLE);
        StringBuilder says = new StringBuilder();
        for (String no : now.no) says.append(no).append('\n');
        TextView later = findViewById(R.id.capture_later);
        later.setText(says.append(now.later(this)).toString().trim());
        later.setVisibility(later.length() > 0 ? View.VISIBLE : View.GONE);
    }

    /** Put away without a task to put them on: what was copied goes too. */
    @Override
    protected void onDestroy() {
        if (isFinishing() && !kept) Brought.drop(this, id);
        super.onDestroy();
    }

    private void add(JSONObject me) {
        String said = inOneLine(words.getText().toString());
        if (said.isEmpty() || bringing) return;
        String body;
        try {
            JSONObject all = new JSONObject()
                .put(said.equals(shared) ? "title" : "text", said)
                .put("note", note.getText().toString().trim())
                .put("timezone", TimeZone.getDefault().getID())
                .put("at", Instant.now().toString());
            // (what wasn't chosen isn't said: then the words are read, and it's where it always was)
            if (when != Places.NEVER) all.put("date", Places.day(when));
            if (!where.isEmpty()) all.put("projectId", where);
            body = all.toString();
        } catch (JSONException never) {
            return;
        }
        // (before it's asked: should the phone close Kanbo meanwhile, or nobody answer, it's asked again, and has them)
        JSONArray files = taken == null ? new JSONArray() : taken.files;
        try {
            kept = Brought.begin(this, id) && Brought.keep(
                this,
                new JSONObject().put("id", id).put("user", me.optString("user")).put("title", said).put("body", body).put("made", System.currentTimeMillis()).put("sent", 0).put("files", files)
            );
        } catch (JSONException never) {
            return;
        }
        if (!kept && files.length() > 0) {
            tell(getString(R.string.capture_no_room));
            return;
        }
        why.setVisibility(View.GONE);
        add.setEnabled(false);
        add.setText(R.string.capture_adding);
        Context kanbo = getApplicationContext();
        new Thread(() -> {
            Press.Answer answer = Press.ask(me, "/task", body, id, 8_000);
            boolean in = answer.status >= 200 && answer.status < 300, no = Press.isNo(answer), out = answer.status == 401 && Press.shut(kanbo, me), stays = kept;
            String task = Press.in(answer.words, "id"), why = Press.in(answer.words, "message");
            // (without the task's id it's left open, and asked again when Kanbo opens)
            if (in && (!task.isEmpty() || files.length() == 0)) Brought.answered(kanbo, id, task, null);
            runOnUiThread(() -> {
                if (!in && !no && (stays || (!out && Press.send(kanbo, "/task", body, id, said, "/today", me.optString("user"), "add:" + id)))) {
                    // (signed out elsewhere: it's asked for once they're signed in here again)
                    if (stays && !out) Press.sendTask(kanbo, id, me.optString("user"));
                    Toast.makeText(kanbo, out ? R.string.capture_out : R.string.capture_later, Toast.LENGTH_LONG).show();
                    finish();
                } else if (in) {
                    // (when it isn't where it was to go, that's said instead: the phone gives these words two lines at most)
                    Toast.makeText(kanbo, Notices.or(Press.in(answer.words, "instead"), getString(R.string.capture_added, added(answer.words, said))), Toast.LENGTH_LONG).show();
                    TodayWidget.refresh(kanbo);
                    finish();
                } else if (isFinishing() || isDestroyed()) {
                    // (put away meanwhile: Kanbo says it when it's next opened, and has all of it. What was only words is told at once as well)
                    if (files.length() == 0) Notices.say(kanbo, said, why.isEmpty() ? kanbo.getString(R.string.capture_no) : stays ? kanbo.getString(R.string.notices_no_task, why) : why, "/today", "add:" + id, false);
                    Brought.answered(kanbo, id, null, why);
                } else {
                    Brought.unkeep(kanbo, id);
                    kept = false;
                    add.setText(R.string.capture_add);
                    add.setEnabled(true);
                    tell(Notices.or(why, getString(R.string.capture_no)));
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
