package local.tsuzuki.tv;

import android.util.AtomicFile;
import org.json.JSONObject;
import org.json.JSONTokener;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Single serialized file I/O lane shared by every NativeBridge instance.
 * Writes are acknowledged only after the actual atomic commit and readback.
 * This intentionally never deletes a previously committed data file. */
final class LocalDataFile {
    static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private final File base;
    private final File old;
    private final AtomicFile atomic;

    LocalDataFile(File directory, String name, String oldName) {
        base = new File(directory, name);
        old = new File(directory, oldName);
        atomic = new AtomicFile(base);
    }

    interface Writer {
        void write(FileOutputStream stream) throws IOException;
    }

    // Package-visible so Robolectric can inject a partial-write failure
    // and verify rollback using Android AtomicFile, not just a JS mock.
    static void writeAtomically(AtomicFile file, Writer writer) throws IOException {
        FileOutputStream stream = file.startWrite();
        try {
            writer.write(stream);
            stream.getFD().sync();
        } catch (IOException | RuntimeException error) {
            file.failWrite(stream);
            throw error;
        }
        file.finishWrite(stream);
    }

    private void commit(byte[] bytes) throws IOException {
        writeAtomically(atomic, stream -> stream.write(bytes));
        // AtomicFile.finishWrite() returns void; a rename/fsync failure
        // must not be reported as a successful durable account binding.
        if (!Arrays.equals(bytes, atomic.readFully())) {
            throw new IOException("Atomic commit not verified");
        }
    }

    private static byte[] readLegacy(File file) throws IOException {
        try (FileInputStream in = new FileInputStream(file);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[16384];
            int n;
            while ((n = in.read(chunk)) != -1) out.write(chunk, 0, n);
            return out.toByteArray();
        }
    }

    private static void validate(byte[] bytes) throws IOException {
        try {
            JSONTokener input = new JSONTokener(new String(bytes, StandardCharsets.UTF_8));
            Object parsed = input.nextValue();
            if (!(parsed instanceof JSONObject) ||
                !(((JSONObject) parsed).opt("library") instanceof JSONObject) ||
                input.nextClean() != 0) throw new IOException("Missing or incomplete library");
        } catch (Exception error) {
            throw new IOException("Invalid local library", error);
        }
    }

    String read() throws IOException {
        try {
            byte[] data = atomic.readFully(); // recovers previous backup if needed
            validate(data);
            return new String(data, StandardCharsets.UTF_8);
        } catch (FileNotFoundException absent) {
            // Don't treat a permission error, existing base or recovery backup as
            // an empty profile — that could cause the next write to erase it.
            if (base.exists() || new File(base.getPath() + ".bak").exists()) throw absent;
        }
        // Old releases used .tmp and sometimes lost the base name during rename.
        // Recover only a fully parseable library and only if no atomic data exists;
        // never remove either legacy file, and never prefer tmp over a valid base.
        // A .new without any committed base is not guaranteed complete. Keep it
        // for explicit recovery rather than silently overwriting it with old data.
        if (new File(base.getPath() + ".new").exists())
            throw new IOException("Uncommitted library");
        File legacyTmp = new File(base.getPath() + ".tmp");
        IOException invalid = null;
        for (File candidate : new File[]{legacyTmp, old}) {
            if (!candidate.exists()) continue;
            byte[] bytes;
            try {
                bytes = readLegacy(candidate);
                validate(bytes);
            } catch (IOException failure) {
                invalid = failure;
                continue;
            }
            commit(bytes);
            return new String(bytes, StandardCharsets.UTF_8);
        }
        if (invalid != null) throw invalid;
        return "null";
    }

    void write(String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        validate(bytes);
        commit(bytes);
    }
}
