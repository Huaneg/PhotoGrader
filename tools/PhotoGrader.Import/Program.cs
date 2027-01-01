using System.IO;
using System.Security.Cryptography;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using PhotoGrader.Core;

Console.OutputEncoding = System.Text.Encoding.UTF8;

return Run(args);

static int Run(string[] args)
{
    if (args.Length < 2)
    {
        Console.WriteLine("用法：");
        Console.WriteLine("  PhotoGrader.Import import <目标目录> <备份包1> [<备份包2> ...]");
        Console.WriteLine("  PhotoGrader.Import verify <目录>");
        Console.WriteLine("  PhotoGrader.Import smoke <目录>   （对每张图写入评分与提示词后回读并解码）");
        Console.WriteLine("  PhotoGrader.Import scan <目录>    （按图库逻辑全量扫描，输出统计）");
        return 2;
    }

    return args[0] switch
    {
        "import" => Import(args),
        "verify" => Verify(args[1]),
        "smoke" => Smoke(args[1]),
        "scan" => Scan(args[1]),
        _ => Usage(),
    };
}

static int Scan(string directory)
{
    try
    {
        PhotoLibrary library = PhotoLibrary.Load(directory);
        Console.WriteLine($"扫描完成：{library.LastReport}");
        Console.WriteLine($"带提示词：{library.Entries.Count(e => e.HasPrompt)} 张");

        Dictionary<string, int> extensions = library.Entries
            .GroupBy(e => Path.GetExtension(e.FileName).ToLowerInvariant())
            .OrderBy(g => g.Key)
            .ToDictionary(g => g.Key, g => g.Count());
        Console.WriteLine("扩展名分布：" + string.Join("，", extensions.Select(kv => $"{kv.Key} {kv.Value}")));
        return 0;
    }
    catch (Exception ex)
    {
        Console.WriteLine("扫描失败：" + ex);
        return 1;
    }
}

static int Usage()
{
    Console.WriteLine("未知子命令。");
    return 2;
}

static int Import(string[] args)
{
    string destination = args[1];
    var archives = args.Skip(2).ToArray();
    if (archives.Length == 0)
    {
        Console.WriteLine("没有提供备份包。");
        return 2;
    }

    var progress = new Progress<ImportProgress>(p =>
    {
        Console.WriteLine($"[{p.Stage}] 第 {p.PartIndex}/{p.PartCount} 卷，已扫描 {p.Scanned}/{p.TotalImages}，已导入 {p.Imported}/{p.TotalOutputs}");
    });

    try
    {
        ImportReport report = BackupImporter.Import(archives, destination, progress);
        Console.WriteLine();
        Console.WriteLine("=== 导入完成 ===");
        Console.WriteLine($"备份标识：{report.BackupName}");
        Console.WriteLine($"任务数：{report.TaskCount}，输出哈希：{report.OutputHashCount}");
        Console.WriteLine($"扫描图片条目：{report.ImageEntriesScanned}");
        Console.WriteLine($"已导入：{report.Imported}，跳过参考图：{report.SkippedReferenceImages}，" +
                          $"已导入过：{report.SkippedAlreadyImported}，失败：{report.Failed}");
        Console.WriteLine($"缺少文件的输出：{report.MissingOutputFiles}");
        Console.WriteLine($"耗时：{report.ElapsedMs} ms");
        if (report.MissingHashes.Count > 0)
        {
            Console.WriteLine("缺少文件（前 5 个）：");
            foreach (string hash in report.MissingHashes.Take(5)) Console.WriteLine("  " + hash);
        }

        foreach (ImportFailure failure in report.Failures.Take(10))
        {
            Console.WriteLine($"  ! {failure.Entry}: {failure.Reason}");
        }

        Console.WriteLine($"报告：{Path.Combine(destination, "import-report.json")}");
        return report.Imported > 0 && report.Failed == 0 ? 0 : 1;
    }
    catch (Exception ex)
    {
        Console.WriteLine("导入失败：" + ex);
        return 1;
    }
}

static int Verify(string directory)
{
    if (!Directory.Exists(directory))
    {
        Console.WriteLine($"目录不存在：{directory}");
        return 2;
    }

    var files = Directory
        .EnumerateFiles(directory, "*", SearchOption.AllDirectories)
        .Where(ImageContainers.IsSupportedPath)
        .OrderBy(f => f, StringComparer.OrdinalIgnoreCase)
        .ToList();

    Console.WriteLine($"=== 校验 {directory} ===");
    Console.WriteLine($"共 {files.Count} 张图片");

    var byExtension = new Dictionary<string, (int Total, int Decoded, int Prompt, int Failed)>();

    int decoded = 0;
    int withPrompt = 0;
    int failed = 0;
    int dimensionMismatch = 0;

    foreach (string file in files)
    {
        string extension = Path.GetExtension(file).ToLowerInvariant();
        (int Total, int Decoded, int Prompt, int Failed) stat = byExtension.GetValueOrDefault(extension, (0, 0, 0, 0));
        stat.Total++;

        try
        {
            BitmapDecoder decoder = BitmapDecoder.Create(
                new Uri(file), BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad);
            BitmapFrame frame = decoder.Frames[0];
            decoded++;
            stat.Decoded++;

            PromptReadResult prompt = PromptStore.Read(file);
            GradeReadResult grade = GradeStore.Read(file);

            if (prompt.Status != PromptStatus.Ok && prompt.Detail is not null)
            {
                Console.WriteLine($"  ? {Path.GetFileName(file)} 提示词状态 {prompt.Status}: {prompt.Detail}");
            }

            if (prompt.HasPrompt) withPrompt++;
            if (prompt.HasPrompt) stat.Prompt++;

            if (grade.Dimension.Width != frame.PixelWidth || grade.Dimension.Height != frame.PixelHeight)
            {
                dimensionMismatch++;
            }
        }
        catch (Exception ex)
        {
            failed++;
            stat.Failed++;
            Console.WriteLine($"  ! {Path.GetFileName(file)} 解码失败：{ex.GetType().Name} {ex.Message}");
        }

        byExtension[extension] = stat;
    }

    Console.WriteLine();
    Console.WriteLine($"解码成功：{decoded}/{files.Count}，带提示词：{withPrompt}，解码失败：{failed}，尺寸不一致：{dimensionMismatch}");
    foreach ((string extension, var stat) in byExtension.OrderBy(kv => kv.Key))
    {
        Console.WriteLine($"  {extension}: 共 {stat.Total}，解码 {stat.Decoded}，提示词 {stat.Prompt}，失败 {stat.Failed}");
    }

    return failed == 0 ? 0 : 1;
}

/// <summary>对真实样本做写入 → 回读 → 系统解码（WIC）的往返验证。</summary>
static int Smoke(string directory)
{
    if (!Directory.Exists(directory))
    {
        Console.WriteLine($"目录不存在：{directory}");
        return 2;
    }

    var files = Directory
        .EnumerateFiles(directory, "*", SearchOption.AllDirectories)
        .Where(ImageContainers.IsSupportedPath)
        .OrderBy(f => f, StringComparer.OrdinalIgnoreCase)
        .ToList();

    Console.WriteLine($"=== 写入往返验证：{directory}，共 {files.Count} 张 ===");

    var promptText = "极简桌面静物，浅灰背景，柔和侧逆光，产品居中，留白充足。" + new string('·', 2000);
    int ok = 0;
    int failed = 0;

    foreach (string file in files)
    {
        try
        {
            long before = new FileInfo(file).Length;
            string pixelHashBefore = PixelHash(file);

            GradeStore.Write(file, new GradeRecord { Rating = 5, Flag = GradeFlag.Picked, Label = GradeLabel.Purple });
            PromptStore.Write(file, new PromptRecord { Prompt = promptText, TaskId = "task-smoke" });

            PromptReadResult prompt = PromptStore.Read(file);
            GradeReadResult grade = GradeStore.Read(file);

            string pixelHashAfter = PixelHash(file);
            BitmapDecoder decoder = BitmapDecoder.Create(
                new Uri(file), BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad);
            BitmapFrame frame = decoder.Frames[0];

            bool promptOk = prompt.HasPrompt && prompt.Record!.Prompt == promptText;
            bool gradeOk = grade.HasGrade && grade.Record!.Rating == 5;
            bool sizeOk = grade.Dimension.Width == frame.PixelWidth && grade.Dimension.Height == frame.PixelHeight;
            bool pixelsOk = pixelHashBefore == pixelHashAfter;
            long after = new FileInfo(file).Length;

            if (promptOk && gradeOk && sizeOk && pixelsOk)
            {
                ok++;
                Console.WriteLine($"  ok  {Path.GetFileName(file)}  {frame.PixelWidth}x{frame.PixelHeight}  {before} → {after} 字节");
            }
            else
            {
                failed++;
                Console.WriteLine($"  !   {Path.GetFileName(file)} 提示词 {prompt.Status}，评分 {grade.Status}，" +
                                  $"尺寸 {grade.Dimension.Width}x{grade.Dimension.Height} vs {frame.PixelWidth}x{frame.PixelHeight}，" +
                                  $"像素一致={pixelsOk}");
            }
        }
        catch (Exception ex)
        {
            failed++;
            Console.WriteLine($"  !   {Path.GetFileName(file)} {ex.GetType().Name} {ex.Message}");
        }
    }

    Console.WriteLine($"通过 {ok}，失败 {failed}");
    return failed == 0 ? 0 : 1;
}

/// <summary>解码成 BGRA32 后对像素做 SHA-256，用于证明写入没有改动画面。</summary>
static string PixelHash(string path)
{
    BitmapDecoder decoder = BitmapDecoder.Create(
        new Uri(path), BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad);
    BitmapSource source = decoder.Frames[0];
    BitmapSource bgra = new FormatConvertedBitmap(source, PixelFormats.Bgra32, null, 0);

    int stride = bgra.PixelWidth * 4;
    byte[] pixels = new byte[stride * bgra.PixelHeight];
    bgra.CopyPixels(pixels, stride, 0);
    return Convert.ToHexString(SHA256.HashData(pixels));
}
