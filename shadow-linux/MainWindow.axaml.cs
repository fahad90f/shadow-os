using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Threading;

namespace Shadow.Linux;

public partial class MainWindow : Window
{
    readonly Ai _ai = new();
    bool _busy;

    static readonly IBrush Ice = Brush.Parse("#F1F6F9");
    static readonly IBrush Mist = Brush.Parse("#A9B0B5");
    static readonly IBrush Signal = Brush.Parse("#80DBED");
    static readonly IBrush Amber = Brush.Parse("#F5B85C");

    public MainWindow()
    {
        InitializeComponent();

        // Drag the window by its header; close with the button or Escape.
        Header.PointerPressed += (_, e) => { if (e.GetCurrentPoint(this).Properties.IsLeftButtonPressed) BeginMoveDrag(e); };
        CloseBtn.Click += (_, _) => Close();
        KeyDown += (_, e) => { if (e.Key == Key.Escape) Close(); };
        Input.KeyDown += OnInputKey;

        Say("shadow", _ai.Ready
            ? "Shadow is ready. Type anything, or ask me to help."
            : "Welcome. I need an AI key before I can answer.\n" + _ai.SetupHint);
        Opened += (_, _) => Input.Focus();
    }

    async void OnInputKey(object? sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter || _busy) return;
        var text = Input.Text?.Trim();
        if (string.IsNullOrEmpty(text)) return;
        Input.Text = "";
        Say("you", text);

        if (!_ai.Ready) { Say("shadow", "No AI key yet.\n" + _ai.SetupHint); return; }

        _busy = true;
        Dot.Fill = Amber;
        Status.Text = "thinking…";
        try
        {
            var reply = await _ai.Ask(text);
            Say("shadow", reply);
        }
        catch (Exception ex)
        {
            Say("error", ex.Message);
        }
        finally
        {
            _busy = false;
            Dot.Fill = Signal;
            Status.Text = "ready";
        }
    }

    // One line in the transcript: a dim label, then the words on your screen (no bubbles).
    void Say(string who, string text)
    {
        var label = who switch { "you" => "You", "error" => "Error", _ => "Shadow" };
        var tint = who switch { "you" => Mist, "error" => Amber, _ => Signal };

        var block = new StackPanel { Spacing = 4 };
        block.Children.Add(new TextBlock
        {
            Text = label.ToUpperInvariant(),
            Foreground = tint,
            FontSize = 12,
            FontWeight = FontWeight.SemiBold,
            LetterSpacing = 2,
        });
        block.Children.Add(new TextBlock
        {
            Text = text,
            Foreground = who == "you" ? Ice : (who == "error" ? Amber : Ice),
            FontSize = 16,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 24,
        });
        Transcript.Children.Add(block);
        Dispatcher.UIThread.Post(() => Scroll.ScrollToEnd(), DispatcherPriority.Background);
    }
}
