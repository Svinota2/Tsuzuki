package local.tsuzuki.tv;

import static org.junit.Assert.*;
import android.util.AtomicFile;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.TimeUnit;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk={23,35},manifest=Config.NONE)
public class LocalDataFileTest {
    @Rule public TemporaryFolder temp = new TemporaryFolder();
    private static final String ONE = "{\"library\":{},\"prefs\":{\"cloudOwner\":\"A\"}}";
    private static final String TWO = "{\"library\":{},\"prefs\":{\"cloudOwner\":\"B\"}}";
    private static final String DATA = "data.json", OLD = "old.json";
    private LocalDataFile file(){return new LocalDataFile(temp.getRoot(),DATA,OLD);}
    private File path(String name){return new File(temp.getRoot(),name);}
    private void legacy(String name,String value)throws Exception{
        Files.write(path(name).toPath(),value.getBytes(StandardCharsets.UTF_8));
    }
    @Test public void partialWriteRollbackPreservesPriorData() throws Exception {
        file().write(ONE);
        AtomicFile f=new AtomicFile(path(DATA));
        assertThrows(IOException.class,()->LocalDataFile.writeAtomically(f,out->{
            out.write("{\"partial".getBytes(StandardCharsets.UTF_8));
            throw new IOException("synthetic disk failure");
        }));
        assertEquals(ONE,file().read());
        file().write(TWO);
        assertEquals(TWO,file().read());
    }
    @Test public void queueSerializesSavesThenRecreationRead() throws Exception {
        var first=LocalDataFile.IO.submit(()->{file().write(ONE);return null;});
        var second=LocalDataFile.IO.submit(()->{file().write(TWO);return null;});
        var read=LocalDataFile.IO.submit(()->file().read());
        first.get(5,TimeUnit.SECONDS);second.get(5,TimeUnit.SECONDS);
        assertEquals(TWO,read.get(5,TimeUnit.SECONDS));
    }
    @Test public void validCommittedDataWinsOverLegacyTmp() throws Exception {
        file().write(ONE);
        legacy(DATA+".tmp",TWO);
        legacy(OLD,TWO);
        assertEquals(ONE,file().read());
        assertTrue(path(DATA+".tmp").exists());
    }
    @Test public void onlyValidLegacyRecoveredWithoutDeletingSource() throws Exception {
        legacy(DATA+".tmp","broken");
        legacy(OLD,ONE);
        assertEquals(ONE,file().read());
        assertTrue(path(DATA+".tmp").exists());
        assertTrue(path(OLD).exists());
        assertEquals(ONE,file().read());
    }
    @Test public void missingBaseCanRecoverCompleteLegacyTmp() throws Exception {
        legacy(DATA+".tmp",ONE);
        assertEquals(ONE,file().read());
        assertTrue(path(DATA+".tmp").exists());
    }
    @Test public void corruptOnlyCandidateCannotBecomeEmptyProfile() throws Exception {
        legacy(DATA+".tmp","broken");
        assertThrows(IOException.class,()->file().read());
        assertFalse(path(DATA).exists());
        assertEquals("broken",new String(Files.readAllBytes(path(DATA+".tmp").toPath()),StandardCharsets.UTF_8));
    }
    @Test public void rejectedInvalidSaveKeepsOldFile() throws Exception {
        file().write(ONE);
        assertThrows(IOException.class,()->file().write("{\"oops\":true}"));
        assertEquals(ONE,file().read());
    }
}
