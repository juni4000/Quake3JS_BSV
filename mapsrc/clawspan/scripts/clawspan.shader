textures/clawspan/sky
{
	qer_editorimage textures/clawspan/sky_up.png
	surfaceparm noimpact
	surfaceparm nolightmap
	surfaceparm sky
    q3map_sun 1.00 0.62 0.32 120 210 38
	q3map_skylight 110 4
	q3map_globaltexture
	skyparms env/clawspan/sky 512 -
}

textures/clawspan/logo
{
	qer_editorimage textures/clawspan/logo.png
	surfaceparm nolightmap
	{
		map textures/clawspan/logo.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.12
		rgbGen wave sin 0.25 0.12 0 0.4
	}
}

textures/clawspan/screen_safedeal
{
	qer_editorimage textures/clawspan/screen_safedeal.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_safedeal.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.18
		rgbGen wave sin 0.22 0.1 0 0.5
	}
}

textures/clawspan/screen_bounty
{
	qer_editorimage textures/clawspan/screen_bounty.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_bounty.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.16
		rgbGen wave sin 0.22 0.1 0 0.45
	}
}

textures/clawspan/screen_treasury
{
	qer_editorimage textures/clawspan/screen_treasury.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_treasury.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.14
		rgbGen wave sin 0.22 0.1 0 0.55
	}
}

textures/clawspan/screen_url
{
	qer_editorimage textures/clawspan/screen_url.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_url.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.2
		rgbGen wave sin 0.28 0.12 0 0.6
	}
}

textures/clawspan/light
{
	qer_editorimage textures/clawspan/light.png
	surfaceparm nomarks
	q3map_surfacelight 1800
	q3map_lightimage textures/clawspan/light.png
	{
		map textures/clawspan/light.png
		rgbGen identity
	}
}

textures/clawspan/jumppad
{
	qer_editorimage textures/clawspan/jumppad.png
	surfaceparm nomarks
	q3map_surfacelight 400
	{
		map textures/clawspan/jumppad.png
		rgbGen identity
	}
	{
		map textures/clawspan/jumppad.png
		blendfunc add
		rgbGen wave sin 0.4 0.3 0 1.2
	}
}

textures/clawspan/teleporter
{
	qer_editorimage textures/clawspan/teleporter.png
	surfaceparm nomarks
	q3map_surfacelight 300
	{
		map textures/clawspan/teleporter.png
		rgbGen identity
	}
	{
		map textures/clawspan/teleporter.png
		blendfunc add
		tcMod rotate 40
		rgbGen wave sin 0.35 0.2 0 0.8
	}
}

textures/clawspan/well
{
	qer_editorimage textures/clawspan/well.png
	q3map_surfacelight 250
	{
		map textures/clawspan/well.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0.04 0.02
		rgbGen wave sin 0.2 0.1 0 0.3
	}
}
