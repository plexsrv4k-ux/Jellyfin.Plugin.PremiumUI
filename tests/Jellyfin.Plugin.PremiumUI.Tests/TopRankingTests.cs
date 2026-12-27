using Jellyfin.Plugin.PremiumUI.Configuration;
using Jellyfin.Plugin.PremiumUI.Library;
using Xunit;

namespace Jellyfin.Plugin.PremiumUI.Tests;

public sealed class TopRankingTests
{
    private static readonly Guid _movie = Guid.NewGuid();
    private static readonly Guid _series = Guid.NewGuid();
    private static readonly Guid _other = Guid.NewGuid();
    private static readonly Guid _ana = Guid.NewGuid();
    private static readonly Guid _luis = Guid.NewGuid();

    [Fact]
    public void ViewersWeighMoreThanEpisodesWatchedByOnePerson()
    {
        var plays = Enumerable.Range(0, 50)
            .Select(_ => new TitlePlay(_series, _ana, 1))
            .Append(new TitlePlay(_movie, _ana, 1))
            .Append(new TitlePlay(_movie, _luis, 1));

        Assert.Equal([_movie, _series], TopRanking.Rank(plays, 10));
    }

    [Fact]
    public void PlaysBreakTiesAndLimitAndEmptyIdsAreHonoured()
    {
        TitlePlay[] plays =
        [
            new(_movie, _ana, 1),
            new(_series, _ana, 5),
            new(_other, _ana, 3),
            new(Guid.Empty, _ana, 99)
        ];

        Assert.Equal([_series, _other], TopRanking.Rank(plays, 2));
    }

    [Fact]
    public void NewHomeOptionsSurviveNormalization()
    {
        var defaults = ConfigurationValidator.Normalize(new PluginConfiguration()).Home;
        Assert.True(defaults.HeroDetails && defaults.TopRow && defaults.BecauseRow && defaults.GenreRow && defaults.UserThemes);
        Assert.False(defaults.HeroTrailers);

        var changed = ConfigurationValidator.Normalize(new PluginConfiguration
        {
            Home = new HomeOptions
            {
                HeroDetails = false,
                HeroTrailers = true,
                TopRow = false,
                BecauseRow = false,
                GenreRow = false,
                UserThemes = false
            }
        }).Home;
        Assert.True(changed.HeroTrailers);
        Assert.False(changed.HeroDetails || changed.TopRow || changed.BecauseRow || changed.GenreRow || changed.UserThemes);
    }
}
