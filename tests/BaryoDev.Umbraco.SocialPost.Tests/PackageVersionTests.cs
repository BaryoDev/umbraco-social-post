using System.Text.Json;
using System.Xml.Linq;

namespace BaryoDev.Umbraco.SocialPost.Tests;

/// <summary>The dashboard script URL carries the package version, so browsers fetch the new script after an upgrade.</summary>
public class PackageVersionTests
{
    private static string Root()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "BaryoDev.Umbraco.SocialPost.slnx")))
        {
            dir = dir.Parent;
        }
        return dir?.FullName ?? throw new InvalidOperationException("Repository root not found.");
    }

    [Fact]
    public void Manifest_version_and_script_url_match_the_package_version()
    {
        var src = Path.Combine(Root(), "src", "BaryoDev.Umbraco.SocialPost");
        var version = XDocument.Load(Path.Combine(src, "BaryoDev.Umbraco.SocialPost.csproj"))
            .Descendants("Version").Single().Value;
        using var manifest = JsonDocument.Parse(File.ReadAllText(
            Path.Combine(src, "wwwroot", "App_Plugins", "BaryoDev.SocialPost", "umbraco-package.json")));

        Assert.Equal(version, manifest.RootElement.GetProperty("version").GetString());
        var elements = manifest.RootElement.GetProperty("extensions").EnumerateArray()
            .Where(ext => ext.TryGetProperty("element", out _))
            .Select(ext => ext.GetProperty("element").GetString())
            .ToList();
        Assert.NotEmpty(elements);
        Assert.All(elements, element => Assert.EndsWith($".js?v={version}", element));
    }

    [Fact]
    public void Dashboard_uses_the_versioned_stylesheet_and_no_own_brand_files()
    {
        var script = File.ReadAllText(Path.Combine(Root(), "src", "BaryoDev.Umbraco.SocialPost",
            "wwwroot", "App_Plugins", "BaryoDev.SocialPost", "social-post-dashboard.js"));

        Assert.Contains("const V = new URL(import.meta.url).search;", script);
        Assert.Contains("dashboard.css${V}", script);
        Assert.DoesNotContain("brand.css", script);
        Assert.DoesNotContain("logo.svg", script);
    }
}
