using System.Buffers.Binary;
using System.Text;

namespace PhotoGrader.Core.Tests;

/// <summary>
/// 提示词读写的端到端测试。三种容器各覆盖：首次写入、原地替换、评分写入后提示词仍在、
/// 以及与容器结构相关的断言（JPEG 扫描数据字节不变、WebP RIFF 长度被修正）。
/// </summary>
public sealed class PromptStoreTests : IDisposable
{
    private readonly string _dir;

    public PromptStoreTests()
    {
        _dir = Path.Combine(Path.GetTempPath(), "PhotoGraderTests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_dir);
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(_dir)) Directory.Delete(_dir, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    private string WriteFile(byte[] content, string name)
    {
        string path = Path.Combine(_dir, name);
        File.WriteAllBytes(path, content);
        return path;
    }

    private static PromptRecord Prompt(string text) => new()
    {
        Prompt = text,
        Model = "gpt-image-2",
        TaskId = "task-abc",
        CreatedAt = 1784726400000,
    };

    private const string LongPrompt =
        "一张极简的桌面静物摄影，浅灰背景，一只白色石膏小熊摆在木托盘上，" +
        "侧逆光，柔和阴影，画面留白充足，质感细腻，商业产品风格，8k。";

    // ---------- PNG ----------

    [Fact]
    public void Png_Prompt_Roundtrip_On_Clean_File()
    {
        string path = WriteFile(TestPng.Create(), "clean.png");
        long before = new FileInfo(path).Length;

        PromptWriteResult write = PromptStore.Write(path, Prompt(LongPrompt));

        Assert.True(new FileInfo(path).Length > before);
        Assert.True(write.PromptBytes > 0);

        PromptReadResult read = PromptStore.Read(path);
        Assert.Equal(PromptStatus.Ok, read.Status);
        Assert.Equal(LongPrompt, read.Record!.Prompt);
        Assert.Equal("gpt-image-2", read.Record.Model);
    }

    [Fact]
    public void Png_Prompt_Replace_Changes_Length_And_Keeps_Grade()
    {
        string path = WriteFile(TestPng.Create(), "replace.png");
        PromptStore.Write(path, Prompt("第一版提示词"));
        GradeStore.Write(path, new GradeRecord { Rating = 4, Label = GradeLabel.Blue });

        long lengthBefore = new FileInfo(path).Length;
        PromptStore.Write(path, Prompt(LongPrompt));
        long lengthAfter = new FileInfo(path).Length;

        Assert.True(lengthAfter > lengthBefore);

        PromptReadResult read = PromptStore.Read(path);
        Assert.Equal(LongPrompt, read.Record!.Prompt);
        Assert.Equal(4, read.Grade!.Rating);
        Assert.Equal(GradeLabel.Blue, read.Grade.Label);
    }

    [Fact]
    public void Png_Grade_Write_Preserves_Prompt()
    {
        string path = WriteFile(TestPng.Create(), "preserve.png");
        PromptStore.Write(path, Prompt(LongPrompt));

        // 评分写入走的是原地覆盖 524 字节的路径，必须保留 pl 与提示词块
        GradeStore.Write(path, new GradeRecord { Rating = 5, Flag = GradeFlag.Picked });
        GradeStore.Write(path, new GradeRecord { Rating = 1 });

        PromptReadResult read = PromptStore.Read(path);
        Assert.Equal(PromptStatus.Ok, read.Status);
        Assert.Equal(LongPrompt, read.Record!.Prompt);
        Assert.Equal(1, read.Grade!.Rating);
    }

    [Fact]
    public void Png_Grade_Read_Reports_Prompt_Presence()
    {
        string path = WriteFile(TestPng.Create(), "presence.png");
        Assert.False(GradeStore.Read(path).HasPrompt);
        Assert.Equal(0, GradeStore.Read(path).PromptLength);

        PromptStore.Write(path, Prompt(LongPrompt));

        GradeReadResult grade = GradeStore.Read(path);
        Assert.True(grade.HasPrompt);
        Assert.True(grade.PromptLength > 0);
    }

    [Fact]
    public void Png_Corrupted_Prompt_Reports_Corrupted()
    {
        string path = WriteFile(TestPng.Create(), "corrupt.png");
        PromptStore.Write(path, Prompt("短提示词"));

        // 改坏提示词块内部的载荷字节（不改变长度），CRC 应当发现
        byte[] bytes = File.ReadAllBytes(path);
        long promptStart = bytes.Length - PngTailCodec.TailSize - PngPromptCodec.Build(Prompt("短提示词")).Length;
        bytes[promptStart + PngPromptCodec.HeaderSize + 2] ^= 0xFF;
        File.WriteAllBytes(path, bytes);

        Assert.Equal(PromptStatus.Corrupted, PromptStore.Read(path).Status);
    }

    // ---------- JPEG ----------

    [Fact]
    public void Jpeg_Grade_And_Prompt_Roundtrip_Without_Touching_Scan_Data()
    {
        byte[] original = TestJpeg.Create(320, 240);
        string path = WriteFile(original, "sample.jpg");
        long scanStart = TestJpeg.FindSos(original);

        GradeStore.Write(path, new GradeRecord { Rating = 3, Label = GradeLabel.Red });
        PromptStore.Write(path, Prompt(LongPrompt));

        byte[] after = File.ReadAllBytes(path);
        long newScanStart = TestJpeg.FindSos(after);
        Assert.True(newScanStart >= scanStart);

        // 扫描数据（SOS 到文件末尾）必须逐字节一致 —— 证明没有重编码
        Assert.True(after.Length - newScanStart == original.Length - scanStart);
        for (long i = 0; i < original.Length - scanStart; i++)
        {
            Assert.Equal(original[scanStart + i], after[newScanStart + i]);
        }

        PromptReadResult read = PromptStore.Read(path);
        Assert.Equal(PromptStatus.Ok, read.Status);
        Assert.Equal(LongPrompt, read.Record!.Prompt);
        Assert.Equal(3, read.Grade!.Rating);

        GradeReadResult grade = GradeStore.Read(path);
        Assert.Equal(GradeStatus.Ok, grade.Status);
        Assert.Equal(320, grade.Dimension.Width);
        Assert.Equal(240, grade.Dimension.Height);
        Assert.True(grade.HasPrompt);
    }

    [Fact]
    public void Jpeg_Grade_Overwrite_Keeps_Prompt()
    {
        byte[] original = TestJpeg.Create(64, 64);
        string path = WriteFile(original, "overwrite.jpg");

        GradeStore.Write(path, new GradeRecord { Rating = 2 });
        PromptStore.Write(path, Prompt(LongPrompt));
        long lengthWithPrompt = new FileInfo(path).Length;

        GradeStore.Write(path, new GradeRecord { Rating = 5, Flag = GradeFlag.Rejected });

        Assert.Equal(lengthWithPrompt, new FileInfo(path).Length);
        Assert.Equal(GradeLabel.None, GradeStore.Read(path).Record!.Label);
        Assert.Equal(5, GradeStore.Read(path).Record!.Rating);
        Assert.Equal(LongPrompt, PromptStore.Read(path).Record!.Prompt);
    }

    [Fact]
    public void Jpeg_Prompt_Replace_Replaces_Old_Segments()
    {
        string path = WriteFile(TestJpeg.Create(100, 80), "short.jpg");
        PromptStore.Write(path, Prompt("短"));
        PromptStore.Write(path, Prompt(LongPrompt));

        byte[] bytes = File.ReadAllBytes(path);
        int count = 0;
        int index = 0;
        byte[] tag = Encoding.ASCII.GetBytes("PGPR");
        while ((index = IndexOf(bytes, tag, index)) >= 0)
        {
            count++;
            index += tag.Length;
        }

        Assert.Equal(1, count);
        Assert.Equal(LongPrompt, PromptStore.Read(path).Record!.Prompt);
    }

    // ---------- WebP ----------

    [Fact]
    public void Webp_Grade_And_Prompt_Roundtrip_Keeps_Riff_Size_Valid()
    {
        byte[] original = TestWebp.Create(200, 150);
        string path = WriteFile(original, "sample.webp");

        GradeStore.Write(path, new GradeRecord { Rating = 4, Flag = GradeFlag.Picked });
        PromptStore.Write(path, Prompt(LongPrompt));

        byte[] bytes = File.ReadAllBytes(path);
        uint riffSize = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(4, 4));
        Assert.Equal(bytes.Length - 8, (int)riffSize);

        PromptReadResult read = PromptStore.Read(path);
        Assert.Equal(LongPrompt, read.Record!.Prompt);
        Assert.Equal(4, read.Grade!.Rating);

        GradeReadResult grade = GradeStore.Read(path);
        Assert.Equal(200, grade.Dimension.Width);
        Assert.Equal(150, grade.Dimension.Height);
    }

    [Fact]
    public void Webp_Prompt_Replace_Keeps_Pixels()
    {
        byte[] original = TestWebp.Create(120, 90);
        string path = WriteFile(original, "replace.webp");

        PromptStore.Write(path, Prompt("短"));
        PromptStore.Write(path, Prompt(LongPrompt));

        byte[] bytes = File.ReadAllBytes(path);
        byte[] vp8 = Encoding.ASCII.GetBytes("VP8 ");
        int payloadStart = IndexOf(bytes, vp8, 12) + 8;
        int payloadLength = (int)BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(IndexOf(bytes, vp8, 12) + 4, 4));

        byte[] originalVp8 = Encoding.ASCII.GetBytes("VP8 ");
        int originalStart = IndexOf(original, originalVp8, 12) + 8;
        int originalLength = (int)BinaryPrimitives.ReadUInt32LittleEndian(
            original.AsSpan(IndexOf(original, originalVp8, 12) + 4, 4));

        Assert.Equal(originalLength, payloadLength);
        for (int i = 0; i < payloadLength; i++)
        {
            Assert.Equal(original[originalStart + i], bytes[payloadStart + i]);
        }
    }

    private static int IndexOf(byte[] haystack, byte[] needle, int start)
    {
        for (int i = start; i <= haystack.Length - needle.Length; i++)
        {
            bool match = true;
            for (int j = 0; j < needle.Length; j++)
            {
                if (haystack[i + j] != needle[j])
                {
                    match = false;
                    break;
                }
            }

            if (match) return i;
        }

        return -1;
    }
}

/// <summary>构造结构可扫描的合成 JPEG（无真实熵编码像素，只保证段结构合法）。</summary>
internal static class TestJpeg
{
    public static byte[] Create(int width, int height)
    {
        var bytes = new List<byte>();

        // SOI
        bytes.AddRange([0xFF, 0xD8]);

        // APP0 (JFIF)，长度 16 = 2 + 14
        bytes.AddRange([0xFF, 0xE0, 0x00, 0x10]);
        bytes.AddRange("JFIF\0"u8.ToArray());
        bytes.AddRange([0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);

        // DQT，长度 67 = 2 + 65
        bytes.AddRange([0xFF, 0xDB, 0x00, 0x43, 0x00]);
        for (int i = 0; i < 64; i++) bytes.Add((byte)i);

        // SOF0，长度 17 = 2 + 15
        bytes.AddRange([0xFF, 0xC0, 0x00, 0x11, 0x08]);
        bytes.AddRange(BigEndian(height));
        bytes.AddRange(BigEndian(width));
        bytes.AddRange([0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);

        // SOS，长度 12 = 2 + 10
        bytes.AddRange([0xFF, 0xDA, 0x00, 0x0C, 0x03]);
        bytes.AddRange([0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3F, 0x00]);

        // 伪扫描数据
        for (int i = 0; i < 512; i++) bytes.Add((byte)(0xA5 ^ i));

        // EOI
        bytes.AddRange([0xFF, 0xD9]);
        return [.. bytes];
    }

    public static int FindSos(byte[] bytes)
    {
        for (int i = 0; i + 1 < bytes.Length; i++)
        {
            if (bytes[i] == 0xFF && bytes[i + 1] == 0xDA) return i;
        }

        return -1;
    }

    private static byte[] BigEndian(int value) =>
        [(byte)(value >> 8), (byte)(value & 0xFF)];
}

/// <summary>构造带 VP8X + VP8 块的合成 WebP。</summary>
internal static class TestWebp
{
    public static byte[] Create(int width, int height)
    {
        var bytes = new List<byte>();
        bytes.AddRange("RIFF"u8.ToArray());
        bytes.AddRange([0, 0, 0, 0]); // RIFF size，稍后回填
        bytes.AddRange("WEBP"u8.ToArray());

        // VP8X：flags 1 + reserved 3 + canvas width 3 + height 3
        bytes.AddRange("VP8X"u8.ToArray());
        bytes.AddRange([10, 0, 0, 0]);
        bytes.AddRange([0x10, 0x00, 0x00, 0x00]);
        bytes.AddRange(ThreeLittleEndian(width - 1));
        bytes.AddRange(ThreeLittleEndian(height - 1));

        // VP8：frame tag 3 + 起始码 3 + 宽 2 + 高 2 + 伪数据
        bytes.AddRange("VP8 "u8.ToArray());
        bytes.AddRange([10, 0, 0, 0]);
        bytes.AddRange([0x00, 0x00, 0x00, 0x9D, 0x01, 0x2A]);
        bytes.AddRange([(byte)(width & 0xFF), (byte)((width >> 8) & 0x3F)]);
        bytes.AddRange([(byte)(height & 0xFF), (byte)((height >> 8) & 0x3F)]);

        byte[] result = [.. bytes];
        BinaryPrimitives.WriteUInt32LittleEndian(result.AsSpan(4, 4), (uint)(result.Length - 8));
        return result;
    }

    private static byte[] ThreeLittleEndian(int value) =>
        [(byte)(value & 0xFF), (byte)((value >> 8) & 0xFF), (byte)((value >> 16) & 0xFF)];
}
