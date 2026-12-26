@rem Runs an example under the JIT (run_jit.bat examples/<name>.ts [-- args]), against %D%: donut_interop_shared.dll,
@rem and input_pass.dll (with the default library it links) for the shared InputPass the example
@rem imports. From the repo root, where no ../core/input_pass.dll is, so the import reads
@rem core/input_pass.ts for its declarations.
@pushd %~dp0
rem set D=build-release/bin
rem set D=build-release-own/bin
set D=build-release-rtx-own/bin
@rem nri_interop.dll: the NRI examples' (examples/nri/*.ts).
"tslang.exe" --shared-libs=%D%/donut_interop_shared.dll --shared-libs=%D%/nri_interop.dll examples/golden_line/golden_line.ts -- -dx12 %*
@popd
