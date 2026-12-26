use pulldown_cmark::{Event, Parser, Tag};
use pyo3::prelude::*;

#[pyfunction]
fn extract_links(py: Python<'_>, markdown: &str) -> Vec<(String, usize, usize)> {
    let markdown = markdown.to_owned();
    py.allow_threads(|| {
        Parser::new(&markdown)
            .into_offset_iter()
            .filter_map(|(event, range)| match event {
                Event::Start(Tag::Link { dest_url, .. })
                | Event::Start(Tag::Image { dest_url, .. }) => {
                    Some((dest_url.into_string(), range.start, range.end))
                }
                _ => None,
            })
            .collect()
    })
}

#[pymodule]
fn _markdown_links(module: &Bound<'_, PyModule>) -> PyResult<()> {
    module.add("EXTRACTOR_VERSION", 2)?;
    module.add_function(wrap_pyfunction!(extract_links, module)?)?;
    Ok(())
}
