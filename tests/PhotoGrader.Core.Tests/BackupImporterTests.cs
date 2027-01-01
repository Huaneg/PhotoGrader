using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace PhotoGrader.Core.Tests;

public sealed class BackupImporterTests : IDisposable
{
    private readonly string _dir;

    public BackupImporterTests()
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

    private static string Sha(byte[] bytes) =>
        Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    private static void AddEntry(ZipArchive zip, string name, byte[] bytes)
    {
        ZipArchiveEntry entry = zip.CreateEntry(name, CompressionLevel.NoCompression);
        using Stream stream = entry.Open();
        stream.Write(bytes, 0, bytes.Length);
    }

    private static byte[] Manifest(object value)
    {
        string json = JsonSerializer.Serialize(value);
        return Encoding.UTF8.GetBytes(json);
    }

    private string BuildBackup(byte[] pngA, byte[] pngB, byte[] reference)
    {
        string part1Name = "gpt-image-playground-backup_2026-11-17_00-55-25_02parts_part01.zip";
        string part2Name = "gpt-image-playground-backup_2026-11-17_00-55-25_02parts_part02.zip";

        // 清单里的 imageFiles 只用于还原路径，导入器以包内条目名称为准
        var manifest1 = new Dictionary<string, object?>
        {
            ["version"] = 3,
            ["backupPart"] = 1,
            ["tasks"] = new object[]
            {
                new Dictionary<string, object?>
                {
                    ["id"] = "task-aaa",
                    ["prompt"] = "第一张：白底产品图，柔和光影。",
                    ["apiModel"] = "gpt-image-2",
                    ["apiProvider"] = "openai",
                    ["createdAt"] = 1791812063298,
                    ["finishedAt"] = 1791812123298,
                    ["elapsed"] = 60000,
                    ["status"] = "done",
                    ["params"] = new Dictionary<string, object?> { ["size"] = "1024x1024", ["n"] = 1 },
                    ["inputImageIds"] = Array.Empty<string>(),
                    ["outputImages"] = new[] { Sha(pngA) },
                },
                new Dictionary<string, object?>
                {
                    ["id"] = "task-bbb",
                    ["prompt"] = "第二张：同样的产品，换成浅木色桌面。",
                    ["apiModel"] = "gpt-image-2.5-sunburst",
                    ["createdAt"] = 1791900000000,
                    ["finishedAt"] = 1791900060000,
                    ["elapsed"] = 60000,
                    ["status"] = "done",
                    ["params"] = new Dictionary<string, object?> { ["size"] = "1024x1024" },
                    ["inputImageIds"] = Array.Empty<string>(),
                    ["outputImages"] = new[] { Sha(pngB) },
                },
            },
            ["imageFiles"] = new Dictionary<string, object?>
            {
                [Sha(pngA)] = new Dictionary<string, object?>
                {
                    ["path"] = "images/task-aaa.png",
                    ["createdAt"] = 1791812063298,
                    ["source"] = "generated",
                    ["width"] = 1024,
                    ["height"] = 1024,
                },
            },
        };

        var manifest2 = new Dictionary<string, object?>
        {
            ["version"] = 3,
            ["backupPart"] = 2,
            ["tasks"] = Array.Empty<object>(),
            ["imageFiles"] = new Dictionary<string, object?>
            {
                [Sha(pngB)] = new Dictionary<string, object?>
                {
                    ["path"] = "images/task-bbb.png",
                    ["createdAt"] = 1791900000000,
                    ["source"] = "generated",
                    ["width"] = 512,
                    ["height"] = 512,
                },
            },
        };

        string part1 = Path.Combine(_dir, part1Name);
        using (ZipArchive zip = ZipFile.Open(part1, ZipArchiveMode.Create))
        {
            AddEntry(zip, "manifest.json", Manifest(manifest1));
            AddEntry(zip, "images/task-aaa.png", pngA);
            AddEntry(zip, "images/ref-input.png", reference);
        }

        string part2 = Path.Combine(_dir, part2Name);
        using (ZipArchive zip = ZipFile.Open(part2, ZipArchiveMode.Create))
        {
            AddEntry(zip, "manifest.json", Manifest(manifest2));
            AddEntry(zip, "images/task-bbb.png", pngB);
        }

        return part1 + "|" + part2;
    }

    [Fact]
    public void Imports_Generated_Images_Across_Parts_And_Writes_Prompt()
    {
        byte[] pngA = TestPng.CreateWithSize(1024, 1024, bodyBytes: 6000);
        byte[] pngB = TestPng.CreateWithSize(512, 512, bodyBytes: 3000);
        string[] parts = BuildBackup(pngA, pngB, TestPng.Create(bodyBytes: 100))
            .Split('|');

        string destination = Path.Combine(_dir, "导入");
        ImportReport report = BackupImporter.Import(parts, destination);

        Assert.Equal("backup_2026-11-17_00-55-25", report.BackupName);
        Assert.Equal(2, report.Imported);
        Assert.Equal(1, report.SkippedReferenceImages);
        Assert.Equal(0, report.Failed);
        Assert.Equal(2, report.OutputHashCount);
        Assert.Equal(0, report.MissingOutputFiles);

        string a = Path.Combine(destination, "task-aaa.png");
        string b = Path.Combine(destination, "task-bbb.png");
        Assert.True(File.Exists(a));
        Assert.True(File.Exists(b));

        PromptReadResult promptA = PromptStore.Read(a);
        Assert.Equal(PromptStatus.Ok, promptA.Status);
        Assert.Equal("第一张：白底产品图，柔和光影。", promptA.Record!.Prompt);
        Assert.Equal("task-aaa", promptA.Record.TaskId);
        Assert.Equal("gpt-image-2", promptA.Record.Model);

        PromptReadResult promptB = PromptStore.Read(b);
        Assert.Equal(PromptStatus.Ok, promptB.Status);

        Assert.False(File.Exists(Path.Combine(destination, "ref-input.png")));

        // 文件时间应被设为任务生成时间
        DateTime expected = DateTimeOffset.FromUnixTimeMilliseconds(1791812063298).UtcDateTime;
        DateTime actual = File.GetLastWriteTimeUtc(a);
        Assert.True(Math.Abs((actual - expected).TotalSeconds) < 2, $"文件时间为 {actual}，期望 {expected}");

        Assert.True(File.Exists(Path.Combine(destination, "import-report.json")));
    }

    [Fact]
    public void Second_Import_Skips_Already_Imported_Files()
    {
        byte[] pngA = TestPng.CreateWithSize(800, 600, bodyBytes: 2000);
        byte[] pngB = TestPng.CreateWithSize(400, 400, bodyBytes: 1000);
        string[] parts = BuildBackup(pngA, pngB, TestPng.Create(bodyBytes: 100)).Split('|');
        string destination = Path.Combine(_dir, "再导入");

        BackupImporter.Import(parts, destination);
        ImportReport second = BackupImporter.Import(parts, destination);

        Assert.Equal(0, second.Imported);
        Assert.Equal(2, second.SkippedAlreadyImported);
        Assert.Equal(0, second.MissingOutputFiles);

        string[] files = Directory.GetFiles(destination, "*.png");
        Assert.Equal(2, files.Length);
    }

    [Fact]
    public void Name_Collision_With_Different_Content_Gets_Suffix()
    {
        byte[] pngA = TestPng.CreateWithSize(640, 480, bodyBytes: 1500);
        byte[] pngB = TestPng.CreateWithSize(320, 240, bodyBytes: 800);
        string[] parts = BuildBackup(pngA, pngB, TestPng.Create(bodyBytes: 100)).Split('|');
        string destination = Path.Combine(_dir, "重名");
        Directory.CreateDirectory(destination);

        string existing = Path.Combine(destination, "task-aaa.png");
        File.WriteAllBytes(existing, TestPng.Create(bodyBytes: 900));
        byte[] untouched = File.ReadAllBytes(existing);

        ImportReport report = BackupImporter.Import(parts, destination);

        Assert.Equal(2, report.Imported);
        Assert.True(File.Exists(Path.Combine(destination, "task-aaa (2).png")));
        Assert.Equal(untouched, File.ReadAllBytes(existing));
    }
}
